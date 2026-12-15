import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const base = mkdtempSync(join(tmpdir(), "recovery-test-"));

// Every rclone call, with the sealed bytes read before the temp file goes.
const calls: { command: string; uploaded?: string }[] = [];
const execAsync = vi.fn(async (command: string) => {
	const call: { command: string; uploaded?: string } = { command };
	const local = command.match(/copyto .* '?([^' ]+dokploy-keys-[^' ]+)'? /);
	if (local?.[1]) call.uploaded = await readFile(local[1], "utf8");
	calls.push(call);
	return { stdout: "", stderr: "" };
});
vi.mock("@dokploy/server/utils/process/execAsync", async (importOriginal) => ({
	...(await importOriginal<object>()),
	execAsync,
}));

const twoFactorRows: { id: string; secret: string; backupCodes: string }[] = [];
const mirrors: { ageRecipient: string; destinationId: string }[] = [];
vi.mock("@dokploy/server/db", () => ({
	db: {
		$count: async () => 2,
		query: {
			abhashSecretMirror: { findMany: async () => mirrors },
		},
		select: () => ({ from: async () => twoFactorRows }),
		update: () => ({
			set: (values: { secret: string; backupCodes: string }) => ({
				where: async () => {
					const row = twoFactorRows[0];
					if (row) Object.assign(row, values);
				},
			}),
		}),
	},
}));
vi.mock("@dokploy/server/services/admin", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getDokployUrl: async () => "https://dokploy.example.com",
}));
vi.mock("@dokploy/server/constants", async (importOriginal) => ({
	...(await importOriginal<object>()),
	paths: () => ({ BASE_PATH: base }),
}));

const {
	bundlePathFor,
	openBundle,
	pairBackups,
	placeKeys,
	rewrapTwoFactor,
	sealBackupKeys,
	sealBundle,
	WrongMasterKey,
} = await import("@dokploy/server/services/abhash/recovery");
const { encryptItem, newAgeKeyPair, recoveryItem } = await import(
	"@dokploy/server/services/abhash/secret-mirror"
);

const bundle = {
	format: "dokploy-key-bundle" as const,
	version: 1 as const,
	createdAt: "2026-12-15T01:45:00.000Z",
	dokployUrl: "https://dokploy.example.com",
	backupFile: "webserver-backup-x.zip",
	keys: {
		authSecret: "old-auth-secret",
		encryptionKey: null,
		databaseKeys: "a".repeat(64),
		vaultKeyring: '{"version":1,"current":"k1","keys":{"k1":"x"}}',
		backupEncryptionKey: null,
	},
	summary: { projects: 3, services: 9, servers: 2, secrets: 14 },
};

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
} as never;

afterAll(() => rmSync(base, { recursive: true, force: true }));

beforeEach(() => {
	calls.length = 0;
	mirrors.length = 0;
	twoFactorRows.length = 0;
});

describe("key bundle", () => {
	it("opens with the master key it was sealed to", async () => {
		const { identity, recipient } = await newAgeKeyPair();
		const sealed = await sealBundle(bundle, recipient);
		expect(sealed).toContain("BEGIN AGE ENCRYPTED FILE");
		expect(sealed).not.toContain("old-auth-secret");
		expect(await openBundle(identity, sealed)).toEqual(bundle);
	});

	it("refuses a different key without saying anything about the contents", async () => {
		const { recipient } = await newAgeKeyPair();
		const other = await newAgeKeyPair();
		const sealed = await sealBundle(bundle, recipient);
		await expect(openBundle(other.identity, sealed)).rejects.toBeInstanceOf(
			WrongMasterKey,
		);
		await expect(openBundle("not a key", sealed)).rejects.toBeInstanceOf(
			WrongMasterKey,
		);
		// A well-formed key with a bad checksum: age quotes it in its error.
		const typo = `AGE-SECRET-KEY-1${"Q".repeat(58)}`;
		const error = await openBundle(typo, sealed).catch((e) => e);
		expect(error).toBeInstanceOf(WrongMasterKey);
		expect(error.message).not.toContain("QQQQ");
	});

	it("reads the recovery item the bucket copy writes", async () => {
		const { identity, recipient } = await newAgeKeyPair();
		const item = recoveryItem({
			dokployUrl: "https://dokploy.example.com",
			keyring: "keyring-json",
			authSecret: "auth",
			encryptionKey: null,
			databaseKeys: "db-keys",
		});
		const opened = await openBundle(
			identity,
			await encryptItem(item, recipient),
		);
		expect(opened.keys).toMatchObject({
			vaultKeyring: "keyring-json",
			authSecret: "auth",
			databaseKeys: "db-keys",
		});
		expect(opened.summary).toBeNull();
	});
});

describe("backups in a bucket", () => {
	it("puts the bundle beside the backup, also for encrypted ones", () => {
		expect(bundlePathFor("dokploy/self/webserver-backup-1.zip")).toBe(
			"dokploy/self/webserver-backup-1.zip.keys.age",
		);
		expect(bundlePathFor("self/webserver-backup-1.zip.bin")).toBe(
			"self/webserver-backup-1.zip.keys.age",
		);
	});

	it("lists backups newest first and marks the sealed ones", () => {
		const list = pairBackups([
			{ Path: "self/a.zip", Size: 1, ModTime: "2026-12-13T01:45:00Z" },
			{ Path: "self/b.zip.bin", Size: 2, ModTime: "2026-12-14T01:45:00Z" },
			{ Path: "self/b.zip.keys.age", Size: 3, ModTime: "2026-12-14T01:46:00Z" },
			{
				Path: "dokploy-recovery/recovery.json.age",
				Size: 4,
				ModTime: "2026-12-14T02:00:00Z",
			},
		]);
		expect(list.map((b) => [b.path, b.sealed])).toEqual([
			["self/b.zip.bin", true],
			["self/a.zip", false],
		]);
	});
});

describe("sealing after a backup", () => {
	it("does nothing when recovery isn't set up", async () => {
		expect(await sealBackupKeys(destination, "self/x.zip")).toBe(false);
		expect(calls).toHaveLength(0);
	});

	it("uploads a bundle only the master key opens", async () => {
		const { identity, recipient } = await newAgeKeyPair();
		mirrors.push({ ageRecipient: recipient, destinationId: "d1" });
		expect(await sealBackupKeys(destination, "self/x.zip")).toBe(true);
		const upload = calls.find((c) => c.command.startsWith("rclone copyto"));
		expect(upload?.command).toContain("dokploy-platform/self/x.zip.keys.age");
		const opened = await openBundle(identity, upload?.uploaded ?? "");
		expect(opened.backupFile).toBe("x.zip");
		expect(opened.summary).toEqual({
			projects: 2,
			services: 16,
			servers: 2,
			secrets: 2,
		});
	});
});

describe("putting keys back", () => {
	it("writes the database keys and keyring where Dokploy reads them", async () => {
		writeFileSync(join(base, "encryption.key"), `${"b".repeat(64)}\n`);
		const placed = await placeKeys({
			...bundle,
			keys: { ...bundle.keys, authSecret: null },
		});
		expect(placed).toEqual(["database keys", "vault keyring"]);
		expect(readFileSync(join(base, "encryption.key"), "utf8")).toBe(
			`${"b".repeat(64)}\n${"a".repeat(64)}\n`,
		);
		expect(
			readFileSync(join(base, "abhash", "vault-keyring.json"), "utf8"),
		).toBe(bundle.keys.vaultKeyring);
	});

	it("re-encrypts two-factor secrets for the new auth secret", async () => {
		twoFactorRows.push({
			id: "t1",
			secret: await symmetricEncrypt({ key: "old", data: "TOTPSECRET" }),
			backupCodes: "plain-json",
		});
		expect(await rewrapTwoFactor("old", "new")).toBe(1);
		const row = twoFactorRows[0];
		expect(
			await symmetricDecrypt({ key: "new", data: row?.secret ?? "" }),
		).toBe("TOTPSECRET");
		// Values not encrypted with the old secret are left as they were.
		expect(row?.backupCodes).toBe("plain-json");
	});
});
