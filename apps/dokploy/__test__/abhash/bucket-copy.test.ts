import { readFile } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Every rclone call, with the bytes it would have uploaded read before the
// temp file is removed.
const calls: { command: string; uploaded?: string }[] = [];
let failWith: { stderr: string } | null = null;
const execAsync = vi.fn(async (command: string) => {
	const call: { command: string; uploaded?: string } = { command };
	const local = command.match(/copyto .* '?([^' ]+dokploy-copy-[^' ]+)'? /);
	if (local?.[1]) call.uploaded = await readFile(local[1], "utf8");
	calls.push(call);
	if (failWith) throw Object.assign(new Error("Command failed"), failWith);
	return { stdout: "", stderr: "" };
});
vi.mock("@dokploy/server/utils/process/execAsync", async (importOriginal) => ({
	...(await importOriginal<object>()),
	execAsync,
}));
vi.mock("@dokploy/server/db", () => ({ db: {} }));

const findDestinationById = vi.fn();
vi.mock("@dokploy/server/services/destination", async (importOriginal) => ({
	...(await importOriginal<object>()),
	findDestinationById,
}));

const {
	ageCopyWriter,
	decryptItem,
	encryptItem,
	isAgeRecipient,
	newAgeKeyPair,
	objectName,
	recoveryItem,
	resolveMirrorSink,
} = await import("@dokploy/server/services/abhash/secret-mirror");

const destination = {
	destinationId: "d1",
	name: "R2",
	provider: "Cloudflare",
	accessKey: "AKIA_TEST",
	secretAccessKey: "very-secret-key",
	bucket: "dokploy-platform",
	region: "auto",
	endpoint: "https://acct.r2.cloudflarestorage.com",
	additionalFlags: null,
	encryptionEnabled: false,
	encryptionKey: null,
	organizationId: "org-1",
	createdAt: new Date(),
} as never;

const item = recoveryItem({
	dokployUrl: "https://dokploy.example.com",
	keyring: '{"keys":["k1"]}',
	authSecret: "auth-secret-value",
	encryptionKey: null,
	databaseKeys: "db-key-value",
});

const decrypt = (identity: string, armored: string) =>
	decryptItem(identity, armored);
beforeEach(() => {
	calls.length = 0;
	failWith = null;
	execAsync.mockClear();
	findDestinationById.mockReset();
});

describe("age keys", () => {
	it("makes a pair whose public half passes the check", async () => {
		const pair = await newAgeKeyPair();
		expect(pair.identity).toMatch(/^AGE-SECRET-KEY-1/);
		expect(isAgeRecipient(pair.recipient)).toBe(true);
		expect(isAgeRecipient(` ${pair.recipient} `)).toBe(true);
	});

	it("refuses anything that isn't an age public key", () => {
		expect(isAgeRecipient("")).toBe(false);
		expect(isAgeRecipient("AGE-SECRET-KEY-1ABC")).toBe(false);
		expect(isAgeRecipient("ssh-ed25519 AAAA")).toBe(false);
		expect(isAgeRecipient("age1short")).toBe(false);
	});

	it("encrypts an item only the private key opens, keyed by field id", async () => {
		const pair = await newAgeKeyPair();
		const armored = await encryptItem(item, pair.recipient);
		expect(armored).toContain("BEGIN AGE ENCRYPTED FILE");
		expect(armored).not.toContain("auth-secret-value");
		const doc = await decrypt(pair.identity, armored);
		expect(doc.fields).toEqual({
			dokploy_url: "https://dokploy.example.com",
			vault_keyring: '{"keys":["k1"]}',
			database_keys: "db-key-value",
			auth_secret: "auth-secret-value",
		});
		expect(doc.notes).toContain("/etc/dokploy/encryption.key");

		const other = await newAgeKeyPair();
		await expect(decrypt(other.identity, armored)).rejects.toThrow();
	});
});

describe("the bucket writer", () => {
	it("names objects without odd characters", () => {
		expect(objectName("recovery")).toBe("recovery.json.age");
		expect(objectName("secret:abc_1")).toBe("secret-abc_1.json.age");
		expect(objectName("destination:x/y")).toBe("destination-x-y.json.age");
	});

	it("uploads ciphertext into the recovery folder and returns the object name", async () => {
		const pair = await newAgeKeyPair();
		const id = await ageCopyWriter.upsert(
			{ destination, recipient: pair.recipient },
			"d1",
			item,
			null,
		);
		expect(id).toBe("recovery.json.age");
		expect(calls).toHaveLength(1);
		const [call] = calls;
		expect(call?.command).toContain("rclone copyto");
		expect(call?.command).toContain(
			"dokploy-platform/dokploy-recovery/recovery.json.age",
		);
		expect(call?.uploaded).toContain("BEGIN AGE ENCRYPTED FILE");
		expect(call?.uploaded).not.toContain("auth-secret-value");
		const doc = await decrypt(pair.identity, call?.uploaded ?? "");
		expect(doc.fields.auth_secret).toBe("auth-secret-value");
	});

	it("deletes the object on remove, and treats a missing one as done", async () => {
		await ageCopyWriter.remove(
			{ destination, recipient: "unused" },
			"d1",
			"secret-s1.json.age",
		);
		expect(calls[0]?.command).toContain("rclone deletefile");
		expect(calls[0]?.command).toContain("dokploy-recovery/secret-s1.json.age");

		failWith = { stderr: "ERROR : object not found" };
		await expect(
			ageCopyWriter.remove(
				{ destination, recipient: "unused" },
				"d1",
				"gone.json.age",
			),
		).resolves.toBeUndefined();
	});

	it("proves write access with a probe it removes again", async () => {
		const pair = await newAgeKeyPair();
		await ageCopyWriter.testWrite(
			{ destination, recipient: pair.recipient },
			"d1",
		);
		expect(
			calls.map((c) => c.command.split(" ").slice(0, 2).join(" ")),
		).toEqual(["rclone copyto", "rclone deletefile"]);
		const probe = calls[0]?.command.match(/probe-[0-9a-f]+\.json\.age/)?.[0];
		expect(probe).toBeTruthy();
		expect(calls[1]?.command).toContain(probe as string);
	});

	it("reports the bucket's reason without the keys", async () => {
		const pair = await newAgeKeyPair();
		failWith = { stderr: "Failed to copy: AccessDenied: Access Denied" };
		const error = await ageCopyWriter
			.upsert({ destination, recipient: pair.recipient }, "d1", item, null)
			.catch((e: Error) => e);
		expect(String(error)).toContain("AccessDenied");
		expect(String(error)).not.toContain("very-secret-key");
	});
});

describe("choosing the writer", () => {
	it("sends a destination copy to the bucket writer with its key", async () => {
		findDestinationById.mockResolvedValue(destination);
		const sink = await resolveMirrorSink({
			vaultProviderId: null,
			destinationId: "d1",
			ageRecipient: "age1xyz",
		});
		expect(sink.writer).toBe(ageCopyWriter);
		expect(sink.config).toEqual({ destination, recipient: "age1xyz" });
		expect(findDestinationById).toHaveBeenCalledWith("d1");
	});

	it("won't write a bucket copy without a key", async () => {
		await expect(
			resolveMirrorSink({
				vaultProviderId: null,
				destinationId: "d1",
				ageRecipient: null,
			}),
		).rejects.toThrow("no encryption key");
	});

	it("refuses a copy with no target at all", async () => {
		await expect(
			resolveMirrorSink({
				vaultProviderId: null,
				destinationId: null,
				ageRecipient: null,
			}),
		).rejects.toThrow("no target");
	});
});
