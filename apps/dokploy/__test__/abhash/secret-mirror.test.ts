import { beforeEach, describe, expect, it, vi } from "vitest";

const op = {
	vaults: { list: vi.fn() },
	items: {
		create: vi.fn(),
		get: vi.fn(),
		put: vi.fn(),
		delete: vi.fn(),
		archive: vi.fn(),
		list: vi.fn(),
	},
	secrets: { resolveAll: vi.fn() },
};
const onePasswordSdk = vi.fn(async (_token: string) => op);

vi.mock(
	"@dokploy/server/utils/vault/onepassword-sdk",
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		onePasswordSdk,
	}),
);
vi.mock("@dokploy/server/db", () => ({ db: {} }));

const {
	destinationItem,
	itemDigest,
	planMirrorSync,
	recoveryItem,
	retryDelayMs,
	secretItem,
} = await import("@dokploy/server/services/abhash/secret-mirror");
const { onePasswordWriter } = await import(
	"@dokploy/server/services/abhash/secret-mirror/onepassword"
);
const { onePasswordClient } = await import(
	"@dokploy/server/utils/vault/onepassword"
);
const { emitVaultChange, onVaultChange } = await import(
	"@dokploy/server/services/abhash/vault/events"
);
const { mergeVaultProviderConfig, VAULT_SECRET_MASK } = await import(
	"@dokploy/server/services/vault-provider"
);

const serviceAccount = {
	providerType: "onepassword" as const,
	authType: "service-account" as const,
	token: "ops_test_token",
};

const secret = (overrides: Record<string, unknown> = {}) =>
	({
		id: "s1",
		organizationId: "org-1",
		name: "STRIPE_KEY",
		description: "Live Stripe key",
		scopeType: "project",
		scopeId: "p1",
		tags: ["payments"],
		currentVersion: 1,
		...overrides,
	}) as never;

beforeEach(() => {
	vi.clearAllMocks();
});

describe("what a copy contains", () => {
	it("keeps the recovery keys concealed and leaves out keys that don't exist", () => {
		const item = recoveryItem({
			dokployUrl: "https://dokploy.example.com",
			keyring: '{"version":1}',
			authSecret: "auth",
			encryptionKey: null,
			databaseKeys: "aa\nbb",
		});
		expect(item.key).toBe("recovery");
		expect(item.title).toBe("Dokploy recovery keys (dokploy.example.com)");
		expect(item.fields.map((f) => [f.id, f.concealed])).toEqual([
			["dokploy_url", false],
			["vault_keyring", true],
			["database_keys", true],
			["auth_secret", true],
		]);
		expect(item.notes).toContain("vault-keyring.json");
		expect(item.notes).toContain("/etc/dokploy/encryption.key");
	});

	it("includes a destination's backup encryption key only when backups are encrypted", () => {
		const base = {
			destinationId: "d1",
			name: "r2",
			provider: "Cloudflare",
			endpoint: "https://r2.example.com",
			bucket: "backups",
			region: "auto",
			accessKey: "AK",
			secretAccessKey: "SK",
			encryptionKey: "EK",
		};
		const plain = destinationItem({
			...base,
			encryptionEnabled: false,
		} as never);
		const encrypted = destinationItem({
			...base,
			encryptionEnabled: true,
		} as never);
		expect(plain.fields.some((f) => f.id === "backup_encryption_key")).toBe(
			false,
		);
		expect(
			encrypted.fields.find((f) => f.id === "backup_encryption_key"),
		).toMatchObject({
			value: "EK",
			concealed: true,
		});
		expect(encrypted.fields.find((f) => f.id === "secret_key")?.concealed).toBe(
			true,
		);
	});

	it("names a secret after its scope and tags it with its project", () => {
		const item = secretItem(secret(), "sk_live", {
			label: "Shop / production",
			project: "Shop",
		});
		expect(item.key).toBe("secret:s1");
		expect(item.title).toBe("STRIPE_KEY (Shop / production)");
		expect(item.tags).toEqual(["Dokploy", "Dokploy/Shop", "Dokploy/payments"]);
		expect(item.fields[0]).toMatchObject({ value: "sk_live", concealed: true });
	});

	it("gives a changed value a new digest and an unchanged one the same", () => {
		const scope = { label: "Shop", project: "Shop" };
		const a = itemDigest(secretItem(secret(), "one", scope));
		expect(itemDigest(secretItem(secret(), "one", scope))).toBe(a);
		expect(itemDigest(secretItem(secret(), "two", scope))).not.toBe(a);
		expect(a).not.toContain("one");
	});
});

describe("planning a run", () => {
	const item = (key: string, value = "v") => ({
		key,
		title: key,
		notes: "",
		tags: [],
		fields: [{ id: "value", label: "v", value, concealed: true }],
	});
	const digest = (i: { fields: { value: string }[] }) =>
		`d-${i.fields[0]?.value}`;

	it("writes new and changed items, skips unchanged ones and removes what is gone", () => {
		const plan = planMirrorSync(
			[item("new"), item("same"), item("changed", "v2"), item("failed")],
			[
				{
					itemKey: "same",
					remoteId: "r1",
					digest: "d-v",
					error: null,
					title: "same",
				},
				{
					itemKey: "changed",
					remoteId: "r2",
					digest: "d-v",
					error: null,
					title: "changed",
				},
				{
					itemKey: "failed",
					remoteId: "r3",
					digest: "d-v",
					error: "boom",
					title: "failed",
				},
				{
					itemKey: "gone",
					remoteId: "r4",
					digest: "d-v",
					error: null,
					title: "gone",
				},
			],
			digest,
		);
		expect(plan.write.map((w) => [w.item.key, w.remoteId])).toEqual([
			["new", null],
			["changed", "r2"],
			["failed", "r3"],
		]);
		expect(plan.unchanged.map((i) => i.key)).toEqual(["same"]);
		expect(plan.remove.map((r) => r.itemKey)).toEqual(["gone"]);
	});

	it("rewrites an item whose earlier write never got an id", () => {
		const plan = planMirrorSync(
			[item("half")],
			[
				{
					itemKey: "half",
					remoteId: null,
					digest: "d-v",
					error: null,
					title: "half",
				},
			],
			digest,
		);
		expect(plan.write).toHaveLength(1);
	});

	it("waits longer after each failure, up to an hour", () => {
		expect(retryDelayMs(1)).toBe(30_000);
		expect(retryDelayMs(2)).toBe(60_000);
		expect(retryDelayMs(5)).toBe(480_000);
		expect(retryDelayMs(20)).toBe(3_600_000);
	});
});

describe("1Password with a service account", () => {
	const mirrorItem = secretItem(secret(), "sk_live", {
		label: "Shop",
		project: "Shop",
	});

	it("lists vaults by name", async () => {
		op.vaults.list.mockResolvedValue([
			{ id: "v2", title: "Server Recovery" },
			{ id: "v1", title: "Engineering" },
		]);
		await expect(
			onePasswordWriter.listTargets(serviceAccount),
		).resolves.toEqual([
			{ id: "v1", name: "Engineering" },
			{ id: "v2", name: "Server Recovery" },
		]);
		expect(onePasswordSdk).toHaveBeenCalledWith("ops_test_token");
	});

	it("creates a secure note with concealed values the first time", async () => {
		op.items.create.mockResolvedValue({ id: "item-1" });
		await expect(
			onePasswordWriter.upsert(serviceAccount, "v1", mirrorItem, null),
		).resolves.toBe("item-1");
		const params = op.items.create.mock.calls[0]?.[0];
		expect(params).toMatchObject({
			vaultId: "v1",
			category: "SecureNote",
			title: "STRIPE_KEY (Shop)",
			sections: [{ id: "dokploy", title: "Dokploy" }],
		});
		expect(params.fields[0]).toMatchObject({
			fieldType: "Concealed",
			value: "sk_live",
			sectionId: "dokploy",
		});
	});

	it("updates the same item when it still exists", async () => {
		op.items.get.mockResolvedValue({ id: "item-1", vaultId: "v1", version: 3 });
		op.items.put.mockResolvedValue({ id: "item-1" });
		await onePasswordWriter.upsert(serviceAccount, "v1", mirrorItem, "item-1");
		expect(op.items.put).toHaveBeenCalledWith(
			expect.objectContaining({
				id: "item-1",
				version: 3,
				title: "STRIPE_KEY (Shop)",
			}),
		);
		expect(op.items.create).not.toHaveBeenCalled();
	});

	it("writes the item again when someone deleted it in 1Password", async () => {
		op.items.get.mockRejectedValue(new Error("item not found"));
		op.items.create.mockResolvedValue({ id: "item-2" });
		await expect(
			onePasswordWriter.upsert(serviceAccount, "v1", mirrorItem, "item-1"),
		).resolves.toBe("item-2");
	});

	it("archives instead of deleting, so a person can get it back", async () => {
		await onePasswordWriter.remove(serviceAccount, "v1", "item-1");
		expect(op.items.archive).toHaveBeenCalledWith("v1", "item-1");
		expect(op.items.delete).not.toHaveBeenCalled();
	});

	it("proves write access with an item it deletes again", async () => {
		op.items.create.mockResolvedValue({ id: "probe" });
		await onePasswordWriter.testWrite(serviceAccount, "v1");
		expect(op.items.delete).toHaveBeenCalledWith("v1", "probe");
	});

	it("explains a missing write permission", async () => {
		op.items.create.mockRejectedValue(
			new Error("permission denied for this vault"),
		);
		await expect(
			onePasswordWriter.testWrite(serviceAccount, "v1"),
		).rejects.toThrow("read and write access");
	});

	it("refuses to copy with a Connect token", async () => {
		await expect(
			onePasswordWriter.listTargets({
				providerType: "onepassword",
				authType: "connect",
				connectUrl: "http://connect:8080",
				token: "t",
			}),
		).rejects.toThrow("service account token");
	});

	it("reads references through the SDK, with or without op://", async () => {
		op.secrets.resolveAll.mockResolvedValue({
			individualResponses: {
				"op://Prod/Stripe/key": { content: { secret: "sk_live" } },
				"op://Prod/Missing/key": { error: { type: "itemNotFound" } },
			},
		});
		await expect(
			onePasswordClient.getSecrets(serviceAccount, [
				"Prod/Stripe/key",
				"op://Prod/Missing/key",
			]),
		).resolves.toEqual({ "Prod/Stripe/key": "sk_live" });
	});
});

describe("change events", () => {
	it("reaches listeners and never fails the change", () => {
		const seen: string[] = [];
		const offBroken = onVaultChange(() => {
			throw new Error("listener broke");
		});
		const off = onVaultChange((change) => seen.push(change.kind));
		const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(() =>
			emitVaultChange({ organizationId: "org-1", kind: "secret" }),
		).not.toThrow();
		expect(seen).toEqual(["secret"]);
		off();
		offBroken();
		emitVaultChange({ organizationId: null, kind: "keyring" });
		expect(seen).toEqual(["secret"]);
		quiet.mockRestore();
	});
});

describe("saved 1Password Connect providers", () => {
	it("can still be edited with the masked token after service accounts arrived", () => {
		const merged = mergeVaultProviderConfig(
			{
				providerType: "onepassword",
				authType: "connect",
				connectUrl: "http://connect:8080",
				token: VAULT_SECRET_MASK,
			},
			{
				providerType: "onepassword",
				connectUrl: "http://connect:8080",
				token: "real",
			} as never,
		);
		expect(merged).toMatchObject({ authType: "connect", token: "real" });
	});
});
