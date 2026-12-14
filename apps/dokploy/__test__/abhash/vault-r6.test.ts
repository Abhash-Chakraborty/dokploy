import {
	constants as cryptoConstants,
	generateKeyPairSync,
	publicEncrypt,
	randomBytes,
} from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const providers = vi.fn();
const orgVariables = vi.fn();
const secretRows = vi.fn();
const projectRows = vi.fn();

vi.mock("@dokploy/server/db", () => ({
	db: {
		query: {
			vaultProvider: { findMany: (...a: unknown[]) => providers(...a) },
			abhashOrgVariables: {
				findFirst: (...a: unknown[]) => orgVariables(...a),
			},
			abhashSecret: { findMany: (...a: unknown[]) => secretRows(...a) },
			projects: { findMany: (...a: unknown[]) => projectRows(...a) },
		},
	},
}));

import {
	explainVariables,
	MASK,
	resolveOrganizationRefs,
} from "@dokploy/server/services/abhash/vault/layers";
import {
	dueReminders,
	rotationDueAt,
	secretStatus,
} from "@dokploy/server/services/abhash/vault/reminders";
import {
	attributeReference,
	findSecretReferences,
	isUnusedSecret,
	secretNamesIn,
} from "@dokploy/server/services/abhash/vault/usage";
import {
	clearVaultCache,
	resolveVaultReferences,
} from "@dokploy/server/utils/vault";
import {
	bitwardenClient,
	clearBitwardenSessions,
	parseBitwardenRef,
} from "@dokploy/server/utils/vault/bitwarden";
import {
	deriveShareableKey,
	encryptEncString,
	keyFromBytes,
	pbkdf2MasterKey,
	stretchMasterKey,
} from "@dokploy/server/utils/vault/bitwarden-crypto";
import {
	hashicorpClient,
	parseHashicorpRef,
} from "@dokploy/server/utils/vault/hashicorp";
import {
	onePasswordClient,
	parseOnePasswordRef,
} from "@dokploy/server/utils/vault/onepassword";
import {
	parseVaultwardenRef,
	vaultwardenClient,
} from "@dokploy/server/utils/vault/vaultwarden";

const mockFetch = vi.fn();
global.fetch = mockFetch as typeof fetch;

const json = (body: unknown, status = 200) =>
	({ ok: status < 400, status, json: async () => body }) as Response;

const urlOf = (call: unknown[]) => String(call[0]);

beforeEach(() => {
	mockFetch.mockReset();
	providers.mockReset();
	orgVariables.mockReset();
	secretRows.mockReset();
	projectRows.mockReset();
	clearVaultCache();
	clearBitwardenSessions();
});

const scope = {
	organizationId: "org-1",
	projectId: "proj-1",
	environmentId: "env-1",
};

describe("reference parsing", () => {
	it("reads 1Password references with and without a section", () => {
		expect(parseOnePasswordRef("op://Prod/Stripe/api key")).toEqual({
			vault: "Prod",
			item: "Stripe",
			section: undefined,
			field: "api key",
		});
		expect(parseOnePasswordRef("Prod/DB/admin/password")).toMatchObject({
			section: "admin",
			field: "password",
		});
		expect(() => parseOnePasswordRef("op://only/two")).toThrow(
			"vault/item/field",
		);
	});

	it("reads Bitwarden references by id, key, and project and key", () => {
		const id = "6c1d7b4e-0f3a-4f6a-9d6e-6a0b1c2d3e4f";
		expect(parseBitwardenRef(`bws://${id}`)).toEqual({ kind: "id", id });
		expect(parseBitwardenRef("DB_URL", "p1")).toEqual({
			kind: "key",
			projectId: "p1",
			key: "DB_URL",
		});
		expect(parseBitwardenRef("p2/DB_URL", "p1")).toMatchObject({
			projectId: "p2",
			key: "DB_URL",
		});
	});

	it("reads Vaultwarden references, keeping slashes in item names", () => {
		expect(parseVaultwardenRef("vw://Shop/DB/password")).toEqual({
			item: "Shop/DB",
			field: "password",
		});
		expect(parseVaultwardenRef("Mail relay")).toEqual({
			item: "Mail relay",
			field: "password",
		});
	});

	it("reads HashiCorp references in both forms", () => {
		expect(parseHashicorpRef("hcv://kv/apps/shop#DB_PASSWORD")).toEqual({
			mount: "kv",
			path: "apps/shop",
			field: "DB_PASSWORD",
		});
		expect(parseHashicorpRef("apps/shop:DB_PASSWORD")).toMatchObject({
			mount: undefined,
			path: "apps/shop",
			field: "DB_PASSWORD",
		});
		expect(() => parseHashicorpRef("hcv://kv#X")).toThrow("hcv://");
	});
});

describe("1Password Connect", () => {
	const config = {
		providerType: "onepassword" as const,
		authType: "connect" as const,
		connectUrl: "http://connect:8080/",
		token: "connect-token",
	};

	it("finds the vault and item by name and reads a field by label", async () => {
		mockFetch.mockImplementation(async (url: string) => {
			if (url.includes("/v1/vaults?filter="))
				return json([{ id: "v1", name: "Prod" }]);
			if (url.includes("/items?filter="))
				return json([{ id: "i1", title: "Stripe" }]);
			if (url.endsWith("/v1/vaults/v1/items/i1")) {
				return json({
					id: "i1",
					title: "Stripe",
					sections: [{ id: "s1", label: "live" }],
					fields: [
						{ id: "f0", label: "key", value: "sk_test", section: { id: "s0" } },
						{ id: "f1", label: "key", value: "sk_live", section: { id: "s1" } },
						{ id: "password", label: "password", value: "pw" },
					],
				});
			}
			return json({}, 404);
		});
		const values = await onePasswordClient.getSecrets(config, [
			"op://Prod/Stripe/live/key",
			"Prod/Stripe/password",
		]);
		expect(values).toEqual({
			"op://Prod/Stripe/live/key": "sk_live",
			"Prod/Stripe/password": "pw",
		});
		for (const call of mockFetch.mock.calls) {
			expect(urlOf(call)).toMatch(/^http:\/\/connect:8080\/v1\//);
			expect((call[1] as RequestInit).headers).toEqual({
				Authorization: "Bearer connect-token",
			});
		}
		// The vault and item are looked up once for both references.
		expect(mockFetch).toHaveBeenCalledTimes(3);
	});

	it("tests the connection by listing vaults and reports a refused token", async () => {
		mockFetch.mockResolvedValue(json({}, 401));
		await expect(onePasswordClient.testConnection(config)).rejects.toThrow(
			"token was refused",
		);
	});
});

const makeBitwarden = () => {
	const clientId = "11111111-2222-3333-4444-555555555555";
	const tokenKey = randomBytes(16);
	const accessToken = `0.${clientId}.client-secret:${tokenKey.toString("base64")}`;
	const orgKeyBytes = randomBytes(64);
	const orgKey = keyFromBytes(orgKeyBytes);
	const payload = encryptEncString(
		JSON.stringify({ encryptionKey: orgKeyBytes.toString("base64") }),
		deriveShareableKey(tokenKey, "accesstoken", "sm-access-token"),
	);
	const jwt = [
		"e30",
		Buffer.from(JSON.stringify({ organization: "org-bw" })).toString(
			"base64url",
		),
		"sig",
	].join(".");
	return { accessToken, orgKey, payload, jwt };
};

describe("Bitwarden Secrets Manager", () => {
	it("logs in, unlocks the organization key and decrypts secrets by key and id", async () => {
		const bw = makeBitwarden();
		const secrets = [
			{
				id: "a0000000-0000-4000-8000-000000000001",
				key: "DB_URL",
				value: "postgres://x",
			},
			{
				id: "a0000000-0000-4000-8000-000000000002",
				key: "API_KEY",
				value: "k-123",
			},
		];
		mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
			if (url === "https://identity.example/connect/token") {
				const body = new URLSearchParams(String(init.body));
				expect(body.get("scope")).toBe("api.secrets");
				expect(body.get("client_secret")).toBe("client-secret");
				return json({
					access_token: bw.jwt,
					expires_in: 3600,
					encrypted_payload: bw.payload,
				});
			}
			if (url === "https://api.example/projects/proj-bw/secrets") {
				return json({
					secrets: secrets.map((s) => ({
						id: s.id,
						key: encryptEncString(s.key, bw.orgKey),
					})),
				});
			}
			if (url === "https://api.example/secrets/get-by-ids") {
				const { ids } = JSON.parse(String(init.body)) as { ids: string[] };
				return json({
					data: secrets
						.filter((s) => ids.includes(s.id))
						.map((s) => ({
							id: s.id,
							key: encryptEncString(s.key, bw.orgKey),
							value: encryptEncString(s.value, bw.orgKey),
						})),
				});
			}
			return json({}, 404);
		});
		const config = {
			providerType: "bitwarden" as const,
			accessToken: bw.accessToken,
			identityUrl: "https://identity.example",
			apiUrl: "https://api.example",
			projectId: "proj-bw",
		};
		const values = await bitwardenClient.getSecrets(config, [
			"DB_URL",
			`bws://${secrets[1]?.id}`,
		]);
		expect(values).toEqual({
			DB_URL: "postgres://x",
			[`bws://${secrets[1]?.id}`]: "k-123",
		});
		await bitwardenClient.getSecrets(config, ["DB_URL"]);
		const logins = mockFetch.mock.calls.filter((c) =>
			urlOf(c).includes("connect/token"),
		);
		expect(logins).toHaveLength(1);
	});

	it("rejects a token that is not a machine account token", async () => {
		await expect(
			bitwardenClient.testConnection({
				providerType: "bitwarden",
				accessToken: "not-a-token",
				identityUrl: "https://identity.example",
				apiUrl: "https://api.example",
			}),
		).rejects.toThrow("machine account access token");
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it("says so when the token's key cannot open the payload", async () => {
		const bw = makeBitwarden();
		const other = makeBitwarden();
		mockFetch.mockResolvedValue(
			json({ access_token: bw.jwt, encrypted_payload: other.payload }),
		);
		await expect(
			bitwardenClient.testConnection({
				providerType: "bitwarden",
				accessToken: bw.accessToken,
				identityUrl: "https://identity.example",
				apiUrl: "https://api.example",
			}),
		).rejects.toThrow("could not unlock");
	});
});

describe("Vaultwarden", () => {
	it("unlocks the account and reads personal and organization items", async () => {
		const email = "Deploy@Example.com";
		const password = "correct horse";
		const iterations = 1000;
		const stretched = stretchMasterKey(
			pbkdf2MasterKey(password, email, iterations),
		);
		const userKeyBytes = randomBytes(64);
		const userKey = keyFromBytes(userKeyBytes);
		const { publicKey, privateKey } = generateKeyPairSync("rsa", {
			modulusLength: 2048,
		});
		const orgKeyBytes = randomBytes(64);
		const orgKey = keyFromBytes(orgKeyBytes);
		const itemKeyBytes = randomBytes(64);
		const sealedOrgKey = publicEncrypt(
			{
				key: publicKey,
				padding: cryptoConstants.RSA_PKCS1_OAEP_PADDING,
				oaepHash: "sha1",
			},
			orgKeyBytes,
		).toString("base64");
		const sync = {
			Profile: {
				Key: encryptEncString(userKeyBytes, stretched),
				PrivateKey: encryptEncString(
					privateKey.export({ format: "der", type: "pkcs8" }),
					userKey,
				),
				Organizations: [{ Id: "org-vw", Key: `4.${sealedOrgKey}` }],
			},
			Ciphers: [
				{
					Id: "c1",
					Name: encryptEncString("Shop DB", keyFromBytes(itemKeyBytes)),
					Key: encryptEncString(itemKeyBytes, userKey),
					Login: {
						Username: encryptEncString("shop", keyFromBytes(itemKeyBytes)),
						Password: encryptEncString("hunter2", keyFromBytes(itemKeyBytes)),
					},
					Fields: [
						{
							Name: encryptEncString("port", keyFromBytes(itemKeyBytes)),
							Value: encryptEncString("5432", keyFromBytes(itemKeyBytes)),
						},
					],
				},
				{
					Id: "c2",
					OrganizationId: "org-vw",
					Name: encryptEncString("Mail relay", orgKey),
					Login: { Password: encryptEncString("smtp-pass", orgKey) },
				},
			],
		};
		mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
			if (url.endsWith("/identity/connect/token")) {
				const body = new URLSearchParams(String(init.body));
				expect(body.get("grant_type")).toBe("client_credentials");
				expect(body.get("scope")).toBe("api");
				return json({ access_token: "vw-token", expires_in: 7200 });
			}
			if (url.endsWith("/identity/accounts/prelogin")) {
				return json({ kdf: 0, kdfIterations: iterations });
			}
			if (url.includes("/api/sync")) return json(sync);
			return json({}, 404);
		});
		const config = {
			providerType: "vaultwarden" as const,
			serverUrl: "https://vw.example/",
			clientId: "user.abc",
			clientSecret: "s",
			email,
			masterPassword: password,
		};
		const values = await vaultwardenClient.getSecrets(config, [
			"vw://Shop DB/password",
			"Shop DB/username",
			"c1/port",
			"Mail relay",
		]);
		expect(values).toEqual({
			"vw://Shop DB/password": "hunter2",
			"Shop DB/username": "shop",
			"c1/port": "5432",
			"Mail relay": "smtp-pass",
		});
		await expect(
			vaultwardenClient.getSecrets({ ...config, masterPassword: "wrong" }, [
				"x",
			]),
		).rejects.toThrow("master password or email is wrong");
	});

	it("refuses Argon2id accounts with a clear message", async () => {
		mockFetch.mockImplementation(async (url: string) =>
			url.endsWith("/prelogin")
				? json({ kdf: 1, kdfIterations: 3 })
				: json({ access_token: "t" }),
		);
		await expect(
			vaultwardenClient.testConnection({
				providerType: "vaultwarden",
				serverUrl: "https://vw2.example",
				clientId: "user.argon",
				clientSecret: "s",
				email: "a@b.c",
				masterPassword: "p",
			}),
		).rejects.toThrow("Argon2id");
	});
});

describe("HashiCorp Vault KV v2", () => {
	it("reads from the mount named in an hcv:// reference", async () => {
		mockFetch.mockResolvedValue(
			json({ data: { data: { DB_PASSWORD: "pw" } } }),
		);
		const values = await hashicorpClient.getSecrets(
			{
				providerType: "hashicorp",
				url: "https://vault.example",
				token: "t",
				mount: "secret",
			},
			["hcv://kv/apps/shop#DB_PASSWORD"],
		);
		expect(values).toEqual({ "hcv://kv/apps/shop#DB_PASSWORD": "pw" });
		expect(urlOf(mockFetch.mock.calls[0] ?? [])).toBe(
			"https://vault.example/v1/kv/data/apps/shop",
		);
	});
});

describe("deploy-time resolution", () => {
	const onePasswordProvider = {
		name: "op",
		organizationId: "org-1",
		providerType: "onepassword",
		config: {
			providerType: "onepassword",
			connectUrl: "http://connect:8080",
			token: "t",
		},
		assignments: [{ projectId: "proj-1", environmentIds: [] }],
	};

	const connectStub = async (url: string) => {
		if (url.includes("/v1/vaults?filter=")) return json([{ id: "v1" }]);
		if (url.includes("/items?filter=")) return json([{ id: "i1" }]);
		return json({
			id: "i1",
			title: "DB",
			fields: [{ id: "p", label: "password", value: "pw-1" }],
		});
	};

	it("resolves a provider reference and serves a repeat from the short cache", async () => {
		providers.mockResolvedValue([onePasswordProvider]);
		mockFetch.mockImplementation(connectStub);
		const env = "DB_PASSWORD=${{vault.op.op://Prod/DB/password}}";
		expect(await resolveVaultReferences(env, scope)).toBe("DB_PASSWORD=pw-1");
		const calls = mockFetch.mock.calls.length;
		expect(await resolveVaultReferences(env, scope)).toBe("DB_PASSWORD=pw-1");
		expect(mockFetch.mock.calls.length).toBe(calls);
	});

	it("goes back to the provider after its settings change", async () => {
		providers.mockResolvedValue([onePasswordProvider]);
		mockFetch.mockImplementation(connectStub);
		const env = "X=${{vault.op.Prod/DB/password}}";
		await resolveVaultReferences(env, scope);
		const calls = mockFetch.mock.calls.length;
		providers.mockResolvedValue([
			{
				...onePasswordProvider,
				config: { ...onePasswordProvider.config, token: "t2" },
			},
		]);
		await resolveVaultReferences(env, scope);
		expect(mockFetch.mock.calls.length).toBeGreaterThan(calls);
	});

	it("keeps resolved values out of error messages", async () => {
		providers.mockResolvedValue([onePasswordProvider]);
		mockFetch.mockImplementation(connectStub);
		await expect(
			resolveVaultReferences(
				"A=${{vault.op.Prod/DB/password}}\nB=${{vault.op.Prod/DB/missing}}",
				scope,
			),
		).rejects.toThrow(/not found/);
		await expect(
			resolveVaultReferences("B=${{vault.op.Prod/DB/missing}}", scope),
		).rejects.not.toThrow(/pw-1/);
	});

	it("substitutes organization variables before anything else", async () => {
		orgVariables.mockResolvedValue({
			env: "REGION=eu-west-1\nDB=${{vault.op.Prod/DB/password}}",
		});
		providers.mockResolvedValue([onePasswordProvider]);
		mockFetch.mockImplementation(connectStub);
		const result = await resolveVaultReferences(
			"AWS_REGION=${{organization.REGION}}\nDB_PASSWORD=${{organization.DB}}",
			scope,
		);
		expect(result).toBe("AWS_REGION=eu-west-1\nDB_PASSWORD=pw-1");
	});

	it("fails on an organization variable that does not exist", async () => {
		orgVariables.mockResolvedValue({ env: "A=1" });
		await expect(
			resolveOrganizationRefs("X=${{organization.MISSING}}", scope),
		).rejects.toThrow("organization.MISSING");
		expect(await resolveOrganizationRefs("X=1", scope)).toBe("X=1");
		expect(orgVariables).toHaveBeenCalledTimes(1);
	});
});

const DAY = 86_400_000;
const at = (iso: string) => new Date(iso);

describe("rotation and expiry reminders", () => {
	const base = {
		createdAt: at("2026-01-01T00:00:00Z"),
		valueUpdatedAt: null,
		rotatedAt: null,
		expiresAt: null,
		rotateEveryDays: null,
		reminders: {},
	};

	it("is quiet until the notice period starts", () => {
		const secret = { ...base, expiresAt: at("2026-03-01T00:00:00Z") };
		expect(dueReminders(secret, at("2026-02-01T00:00:00Z"), 14)).toEqual([]);
		expect(secretStatus(secret, at("2026-02-01T00:00:00Z"), 14)).toBe("ok");
	});

	it("reminds once within the notice period and once more when overdue", () => {
		const secret = { ...base, expiresAt: at("2026-03-01T00:00:00Z") };
		const soon = dueReminders(secret, at("2026-02-20T00:00:00Z"), 14);
		expect(soon).toHaveLength(1);
		expect(soon[0]).toMatchObject({ kind: "expiry", overdue: false });
		expect(secretStatus(secret, at("2026-02-20T00:00:00Z"), 14)).toBe(
			"expiring",
		);

		const sent = { ...secret, reminders: { expiry: soon[0]?.key } };
		expect(dueReminders(sent, at("2026-02-25T00:00:00Z"), 14)).toEqual([]);

		const overdue = dueReminders(sent, at("2026-03-02T00:00:00Z"), 14);
		expect(overdue).toHaveLength(1);
		expect(overdue[0]?.overdue).toBe(true);
		expect(secretStatus(sent, at("2026-03-02T00:00:00Z"), 14)).toBe("expired");
	});

	it("counts rotation from the latest of creation, a new value and Mark rotated", () => {
		const secret = {
			...base,
			rotateEveryDays: 30,
			valueUpdatedAt: at("2026-02-01T00:00:00Z"),
		};
		expect(rotationDueAt(secret)?.toISOString()).toBe(
			"2026-03-03T00:00:00.000Z",
		);
		const now = at("2026-03-05T00:00:00Z");
		expect(secretStatus(secret, now, 7)).toBe("rotation-overdue");
		expect(dueReminders(secret, now, 7)[0]).toMatchObject({
			kind: "rotation",
			overdue: true,
		});

		const marked = { ...secret, rotatedAt: now };
		expect(rotationDueAt(marked)?.getTime()).toBe(now.getTime() + 30 * DAY);
		expect(secretStatus(marked, now, 7)).toBe("ok");
		expect(dueReminders(marked, now, 7)).toEqual([]);
	});

	it("respects a longer notice period", () => {
		const secret = { ...base, rotateEveryDays: 90 };
		const now = at("2026-03-10T00:00:00Z");
		expect(dueReminders(secret, now, 7)).toEqual([]);
		expect(dueReminders(secret, now, 30)).toHaveLength(1);
		expect(secretStatus(secret, now, 30)).toBe("rotation-due");
	});
});

describe("usage tracking", () => {
	const secrets = [
		{
			id: "org",
			name: "DB",
			scopeType: "organization" as const,
			scopeId: "org-1",
		},
		{ id: "proj", name: "DB", scopeType: "project" as const, scopeId: "p1" },
		{ id: "env", name: "DB", scopeType: "environment" as const, scopeId: "e1" },
		{
			id: "only-org",
			name: "MAIL",
			scopeType: "organization" as const,
			scopeId: "org-1",
		},
	];

	it("finds secret names in env text", () => {
		expect([
			...secretNamesIn(
				"A=${{secret.DB}}\nB=${{secret.MAIL}}x${{secret.DB}}",
				null,
			),
		]).toEqual(["DB", "MAIL"]);
	});

	it("attributes a reference to the closest scope, as a deploy resolves it", () => {
		expect(
			attributeReference(secrets, "DB", {
				projectId: "p1",
				environmentId: "e1",
			})?.id,
		).toBe("env");
		expect(
			attributeReference(secrets, "DB", {
				projectId: "p1",
				environmentId: "e2",
			})?.id,
		).toBe("proj");
		expect(
			attributeReference(secrets, "DB", {
				projectId: "p2",
				environmentId: "e3",
			})?.id,
		).toBe("org");
		expect(attributeReference(secrets, "NOPE", {})).toBeUndefined();
	});

	it("lists the services that reference each secret", async () => {
		secretRows.mockResolvedValue(secrets);
		orgVariables.mockResolvedValue({ env: "SHARED=${{secret.MAIL}}" });
		projectRows.mockResolvedValue([
			{
				projectId: "p1",
				name: "Shop",
				env: "",
				environments: [
					{
						environmentId: "e1",
						name: "production",
						env: "",
						applications: [
							{
								applicationId: "a1",
								name: "web",
								env: "DB_URL=${{secret.DB}}",
								buildArgs: null,
								buildSecrets: null,
							},
						],
						compose: [{ composeId: "c1", name: "workers", env: "X=1" }],
						postgres: [],
						mysql: [],
						mariadb: [],
						mongo: [],
						redis: [],
						libsql: [],
					},
					{
						environmentId: "e2",
						name: "staging",
						env: "DB=${{secret.DB}}",
						applications: [],
						compose: [],
						postgres: [
							{ postgresId: "pg1", name: "db", env: "PW=${{secret.MAIL}}" },
						],
						mysql: [],
						mariadb: [],
						mongo: [],
						redis: [],
						libsql: [],
					},
				],
			},
		]);
		const refs = await findSecretReferences("org-1");
		expect(refs.get("env")).toEqual([
			expect.objectContaining({
				type: "application",
				name: "web",
				path: "/dashboard/project/p1/environment/e1/services/application/a1",
			}),
		]);
		expect(refs.get("proj")?.map((r) => r.type)).toEqual(["environment"]);
		expect(refs.get("only-org")?.map((r) => r.name)).toEqual([
			"Organization variables",
			"db",
		]);
		expect(refs.get("org")).toBeUndefined();
	});

	it("flags a secret as unused only when nothing references it and it has not been read lately", () => {
		const now = at("2026-06-01T00:00:00Z");
		const old = { createdAt: at("2026-01-01T00:00:00Z"), lastUsedAt: null };
		expect(isUnusedSecret(old, 0, now)).toBe(true);
		expect(isUnusedSecret(old, 1, now)).toBe(false);
		expect(
			isUnusedSecret(
				{ ...old, lastUsedAt: at("2026-05-25T00:00:00Z") },
				0,
				now,
			),
		).toBe(false);
		expect(
			isUnusedSecret(
				{ createdAt: at("2026-05-30T00:00:00Z"), lastUsedAt: null },
				0,
				now,
			),
		).toBe(false);
	});
});

describe("resolved preview", () => {
	const layers = {
		organization: "REGION=eu-west-1\nSENTRY_DSN=https://key@sentry",
		project:
			"DB_HOST=db.internal\nDB_PASSWORD=plain-but-sensitive\nAPI=${{secret.API_TOKEN}}",
		environment: "LOG_LEVEL=debug",
		service: [
			"PORT=3000",
			"REGION=${{organization.REGION}}",
			"DATABASE=postgres://app:${{secret.DB_PASS}}@${{project.DB_HOST}}/shop",
			"LEVEL=${{environment.LOG_LEVEL}}",
			"UPSTREAM=${{project.API}}",
			"PASSWORD=${{project.DB_PASSWORD}}",
			"STRIPE=${{vault.op.Prod/Stripe/key}}",
			"MISSING=${{project.NOPE}}",
			"COPY=${{PORT}}",
		].join("\n"),
	};
	const rows = Object.fromEntries(
		explainVariables(layers).map((row) => [row.key, row]),
	);

	it("shows plain values with the layer they came from", () => {
		expect(rows.PORT).toMatchObject({
			value: "3000",
			source: "service",
			secret: false,
		});
		expect(rows.REGION).toMatchObject({
			value: "eu-west-1",
			source: "organization",
			secret: false,
		});
		expect(rows.LEVEL).toMatchObject({ value: "debug", source: "environment" });
		expect(rows.COPY).toMatchObject({ value: "3000", source: "service" });
	});

	it("masks vault and provider values, keeping the plain parts", () => {
		expect(rows.DATABASE).toMatchObject({
			value: `postgres://app:${MASK}@db.internal/shop`,
			source: "service",
			secret: true,
			via: ["secret.DB_PASS", "project.DB_HOST"],
		});
		expect(rows.UPSTREAM).toMatchObject({
			value: MASK,
			source: "vault",
			secret: true,
			via: ["project.API", "secret.API_TOKEN"],
		});
		expect(rows.STRIPE).toMatchObject({
			value: MASK,
			source: "provider",
			secret: true,
		});
	});

	it("masks values whose names look sensitive even when they are plain", () => {
		expect(rows.PASSWORD).toMatchObject({
			value: MASK,
			secret: true,
			source: "project",
		});
		const json = JSON.stringify(explainVariables(layers));
		expect(json).not.toContain("plain-but-sensitive");
	});

	it("reports references that point nowhere", () => {
		expect(rows.MISSING?.error).toBe("project.NOPE is not defined");
	});
});
