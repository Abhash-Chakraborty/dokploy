import { createHash } from "node:crypto";
import type { vaultwardenVaultConfigSchema } from "@dokploy/server/db/schema";
import type { z } from "zod";
import {
	type BitwardenKey,
	decryptEncString,
	decryptEncText,
	decryptRsaEncString,
	keyFromBytes,
	pbkdf2MasterKey,
	stretchMasterKey,
} from "./bitwarden-crypto";
import { type VaultClient, vaultFetch } from "./types";

type VaultwardenConfig = z.infer<typeof vaultwardenVaultConfigSchema>;

type Cipher = {
	id: string;
	organizationId?: string | null;
	name?: string;
	key?: string | null;
	notes?: string | null;
	login?: {
		username?: string | null;
		password?: string | null;
		totp?: string | null;
		uris?: { uri?: string | null }[] | null;
	} | null;
	fields?: { name?: string | null; value?: string | null }[] | null;
	deletedDate?: string | null;
};

type SyncResponse = {
	profile?: {
		key?: string;
		privateKey?: string;
		organizations?: { id: string; key?: string }[];
	};
	ciphers?: Cipher[];
};

/** vw://<item>/<field>; the item may contain slashes, the field may not. */
export const parseVaultwardenRef = (raw: string) => {
	const ref = raw.replace(/^vw:\/\//, "");
	const slash = ref.lastIndexOf("/");
	if (slash <= 0) return { item: ref, field: "password" };
	return { item: ref.slice(0, slash), field: ref.slice(slash + 1) };
};

// Older Vaultwarden releases answer in PascalCase.
const camelize = (value: unknown): unknown => {
	if (Array.isArray(value)) return value.map(camelize);
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [
				k.charAt(0).toLowerCase() + k.slice(1),
				camelize(v),
			]),
		);
	}
	return value;
};

const base = (config: VaultwardenConfig) =>
	config.serverUrl.replace(/\/+$/, "");

const deviceId = (config: VaultwardenConfig) => {
	const hex = createHash("sha256")
		.update(`dokploy|${config.serverUrl}|${config.clientId}`)
		.digest("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

const tokens = new Map<string, { token: string; expiresAt: number }>();

const login = async (config: VaultwardenConfig) => {
	const cacheKey = createHash("sha256")
		.update(`${config.serverUrl}|${config.clientId}|${config.clientSecret}`)
		.digest("hex");
	const cached = tokens.get(cacheKey);
	if (cached && cached.expiresAt > Date.now()) return cached.token;
	const response = await vaultFetch(`${base(config)}/identity/connect/token`, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "client_credentials",
			scope: "api",
			client_id: config.clientId,
			client_secret: config.clientSecret,
			deviceType: "25",
			deviceIdentifier: deviceId(config),
			deviceName: "dokploy",
		}).toString(),
	});
	if (!response.ok) {
		throw new Error(
			`Vaultwarden: the server refused the API key (status ${response.status})`,
		);
	}
	const body = (await response.json()) as {
		access_token?: string;
		expires_in?: number;
	};
	if (!body.access_token) {
		throw new Error("Vaultwarden: the server sent no access token");
	}
	tokens.set(cacheKey, {
		token: body.access_token,
		expiresAt: Date.now() + Math.max(60, (body.expires_in ?? 3600) - 60) * 1000,
	});
	return body.access_token;
};

const kdfIterations = async (config: VaultwardenConfig) => {
	const response = await vaultFetch(
		`${base(config)}/identity/accounts/prelogin`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ email: config.email }),
		},
	);
	if (!response.ok) {
		throw new Error(
			`Vaultwarden: could not read the account's key settings (status ${response.status})`,
		);
	}
	const body = camelize(await response.json()) as {
		kdf?: number;
		kdfIterations?: number;
	};
	if (body.kdf !== undefined && body.kdf !== 0) {
		throw new Error(
			"Vaultwarden: this account uses Argon2id, which Dokploy cannot derive without extra dependencies. Switch the account's KDF to PBKDF2 in its security settings.",
		);
	}
	return body.kdfIterations ?? 600_000;
};

/** Unlocks the account and returns the key that opens each cipher. */
export const unlockVaultwarden = (
	sync: SyncResponse,
	email: string,
	masterPassword: string,
	iterations: number,
) => {
	const profile = sync.profile;
	if (!profile?.key) throw new Error("Vaultwarden: the account has no key");
	const stretched = stretchMasterKey(
		pbkdf2MasterKey(masterPassword, email, iterations),
	);
	let userKey: BitwardenKey;
	try {
		userKey = keyFromBytes(decryptEncString(profile.key, stretched));
	} catch {
		throw new Error("Vaultwarden: the master password or email is wrong");
	}
	const orgKeys = new Map<string, BitwardenKey>();
	if (profile.privateKey && profile.organizations?.length) {
		const privateKey = decryptEncString(profile.privateKey, userKey);
		for (const org of profile.organizations) {
			if (!org.key) continue;
			try {
				orgKeys.set(
					org.id,
					keyFromBytes(decryptRsaEncString(org.key, privateKey)),
				);
			} catch {
				// An organization the account can no longer open; its items stay unresolvable.
			}
		}
	}
	return (cipher: Cipher) => {
		const outer = cipher.organizationId
			? orgKeys.get(cipher.organizationId)
			: userKey;
		if (!outer) return null;
		return cipher.key
			? keyFromBytes(decryptEncString(cipher.key, outer))
			: outer;
	};
};

export const readCipherField = (
	cipher: Cipher,
	key: BitwardenKey,
	field: string,
) => {
	const open = (value?: string | null) =>
		value ? decryptEncText(value, key) : undefined;
	switch (field) {
		case "password":
			return open(cipher.login?.password);
		case "username":
			return open(cipher.login?.username);
		case "totp":
			return open(cipher.login?.totp);
		case "notes":
			return open(cipher.notes);
		case "uri":
			return open(cipher.login?.uris?.[0]?.uri);
	}
	for (const custom of cipher.fields ?? []) {
		if (open(custom.name) === field) return open(custom.value) ?? "";
	}
	return undefined;
};

const loadVault = async (config: VaultwardenConfig) => {
	const [token, iterations] = await Promise.all([
		login(config),
		kdfIterations(config),
	]);
	const response = await vaultFetch(
		`${base(config)}/api/sync?excludeDomains=true`,
		{ headers: { Authorization: `Bearer ${token}` } },
	);
	if (!response.ok) {
		throw new Error(`Vaultwarden: sync failed (status ${response.status})`);
	}
	const sync = camelize(await response.json()) as SyncResponse;
	const keyFor = unlockVaultwarden(
		sync,
		config.email,
		config.masterPassword,
		iterations,
	);
	const items = (sync.ciphers ?? [])
		.filter((cipher) => !cipher.deletedDate)
		.flatMap((cipher) => {
			const key = keyFor(cipher);
			if (!key) return [];
			let name = "";
			try {
				name = cipher.name ? decryptEncText(cipher.name, key) : "";
			} catch {
				return [];
			}
			return [{ cipher, key, name }];
		});
	return items;
};

export const vaultwardenClient: VaultClient<VaultwardenConfig> = {
	async getSecrets(config, refs) {
		const items = await loadVault(config);
		const result: Record<string, string> = {};
		for (const ref of refs) {
			const { item, field } = parseVaultwardenRef(ref);
			const matches = items.filter(
				(entry) => entry.cipher.id === item || entry.name === item,
			);
			if (matches.length > 1) {
				throw new Error(
					`Vaultwarden: ${matches.length} items are named "${item}"; use the item id`,
				);
			}
			const match = matches[0];
			if (!match) continue;
			const value = readCipherField(match.cipher, match.key, field);
			if (value !== undefined) result[ref] = value;
		}
		return result;
	},

	async testConnection(config) {
		await loadVault(config);
	},

	async listSecretNames(config) {
		const items = await loadVault(config);
		return items
			.filter((entry) => entry.cipher.login?.password)
			.map((entry) => `${entry.name}/password`)
			.slice(0, 200);
	},
};
