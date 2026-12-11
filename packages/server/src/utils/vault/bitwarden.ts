import { createHash } from "node:crypto";
import type { bitwardenVaultConfigSchema } from "@dokploy/server/db/schema";
import type { z } from "zod";
import {
	type BitwardenKey,
	decryptEncText,
	deriveShareableKey,
	keyFromBytes,
} from "./bitwarden-crypto";
import { type VaultClient, vaultFetch } from "./types";

type BitwardenConfig = z.infer<typeof bitwardenVaultConfigSchema>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const parseAccessToken = (token: string) => {
	const [credentials, encodedKey] = token.trim().split(":");
	const [version, clientId, ...rest] = (credentials ?? "").split(".");
	const clientSecret = rest.join(".");
	const key = Buffer.from(encodedKey ?? "", "base64");
	if (version !== "0" || !clientId || !clientSecret || key.length !== 16) {
		throw new Error(
			"Bitwarden: that is not a machine account access token (expected 0.<id>.<secret>:<key>)",
		);
	}
	return { clientId, clientSecret, encryptionKey: key };
};

export const parseBitwardenRef = (raw: string, defaultProjectId?: string) => {
	const ref = raw.replace(/^bws:\/\//, "");
	if (UUID.test(ref)) return { kind: "id" as const, id: ref };
	const slash = ref.indexOf("/");
	if (slash > 0) {
		return {
			kind: "key" as const,
			projectId: ref.slice(0, slash),
			key: ref.slice(slash + 1),
		};
	}
	return { kind: "key" as const, projectId: defaultProjectId, key: ref };
};

type Session = {
	accessToken: string;
	organizationId: string;
	orgKey: BitwardenKey;
	expiresAt: number;
};

const sessions = new Map<string, Session>();

const trimUrl = (url: string) => url.replace(/\/+$/, "");

const organizationFromJwt = (jwt: string) => {
	try {
		const payload = JSON.parse(
			Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8"),
		) as { organization?: string };
		return payload.organization ?? "";
	} catch {
		return "";
	}
};

const login = async (config: BitwardenConfig): Promise<Session> => {
	const cacheKey = createHash("sha256")
		.update(`${config.identityUrl}|${config.accessToken}`)
		.digest("hex");
	const cached = sessions.get(cacheKey);
	if (cached && cached.expiresAt > Date.now()) return cached;

	const token = parseAccessToken(config.accessToken);
	const response = await vaultFetch(
		`${trimUrl(config.identityUrl)}/connect/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				scope: "api.secrets",
				grant_type: "client_credentials",
				client_id: token.clientId,
				client_secret: token.clientSecret,
			}).toString(),
		},
	);
	if (!response.ok) {
		throw new Error(
			`Bitwarden: the identity server refused the access token (status ${response.status})`,
		);
	}
	const body = (await response.json()) as {
		access_token?: string;
		expires_in?: number;
		encrypted_payload?: string;
	};
	if (!body.access_token || !body.encrypted_payload) {
		throw new Error("Bitwarden: the identity server sent an incomplete reply");
	}
	const tokenKey = deriveShareableKey(
		token.encryptionKey,
		"accesstoken",
		"sm-access-token",
	);
	let payload: { encryptionKey?: string };
	try {
		payload = JSON.parse(decryptEncText(body.encrypted_payload, tokenKey));
	} catch {
		throw new Error(
			"Bitwarden: could not unlock the organization key; check the access token was copied whole",
		);
	}
	if (!payload.encryptionKey) {
		throw new Error("Bitwarden: the token payload has no organization key");
	}
	const session: Session = {
		accessToken: body.access_token,
		organizationId: organizationFromJwt(body.access_token),
		orgKey: keyFromBytes(Buffer.from(payload.encryptionKey, "base64")),
		expiresAt: Date.now() + Math.max(60, (body.expires_in ?? 3600) - 60) * 1000,
	};
	sessions.set(cacheKey, session);
	return session;
};

type EncryptedSecret = {
	id: string;
	key: string;
	value?: string;
	organizationId?: string;
};

const api = async <T>(
	config: BitwardenConfig,
	session: Session,
	path: string,
	init: RequestInit = {},
): Promise<T> => {
	const response = await vaultFetch(`${trimUrl(config.apiUrl)}${path}`, {
		...init,
		headers: {
			Authorization: `Bearer ${session.accessToken}`,
			"Content-Type": "application/json",
			...(init.headers ?? {}),
		},
	});
	if (!response.ok) {
		throw new Error(
			`Bitwarden: request to ${path.split("?")[0]} failed (status ${response.status})`,
		);
	}
	return (await response.json()) as T;
};

const listSecrets = async (
	config: BitwardenConfig,
	session: Session,
	projectId?: string,
) => {
	const path = projectId
		? `/projects/${encodeURIComponent(projectId)}/secrets`
		: `/organizations/${encodeURIComponent(session.organizationId)}/secrets`;
	const body = await api<{ secrets?: EncryptedSecret[] }>(
		config,
		session,
		path,
	);
	return (body.secrets ?? []).map((secret) => ({
		id: secret.id,
		key: decryptEncText(secret.key, session.orgKey),
	}));
};

const getByIds = async (
	config: BitwardenConfig,
	session: Session,
	ids: string[],
) => {
	const body = await api<{ data?: EncryptedSecret[] }>(
		config,
		session,
		"/secrets/get-by-ids",
		{ method: "POST", body: JSON.stringify({ ids }) },
	);
	const values = new Map<string, string>();
	for (const secret of body.data ?? []) {
		if (secret.value === undefined) continue;
		values.set(secret.id, decryptEncText(secret.value, session.orgKey));
	}
	return values;
};

export const bitwardenClient: VaultClient<BitwardenConfig> = {
	async getSecrets(config, refs) {
		const session = await login(config);
		const idByRef = new Map<string, string>();
		const listed = new Map<string, { id: string; key: string }[]>();
		for (const ref of refs) {
			const parsed = parseBitwardenRef(ref, config.projectId);
			if (parsed.kind === "id") {
				idByRef.set(ref, parsed.id);
				continue;
			}
			const scope = parsed.projectId ?? "";
			if (!listed.has(scope)) {
				listed.set(scope, await listSecrets(config, session, parsed.projectId));
			}
			const matches = (listed.get(scope) ?? []).filter(
				(secret) => secret.key === parsed.key,
			);
			if (matches.length > 1) {
				throw new Error(
					`Bitwarden: ${matches.length} secrets are named "${parsed.key}"; reference one by id or project`,
				);
			}
			if (matches[0]) idByRef.set(ref, matches[0].id);
		}
		const ids = [...new Set(idByRef.values())];
		const values = ids.length
			? await getByIds(config, session, ids)
			: new Map();
		const result: Record<string, string> = {};
		for (const [ref, id] of idByRef) {
			const value = values.get(id);
			if (value !== undefined) result[ref] = value;
		}
		return result;
	},

	async testConnection(config) {
		const session = await login(config);
		if (config.projectId) await listSecrets(config, session, config.projectId);
	},

	async listSecretNames(config) {
		const session = await login(config);
		const secrets = await listSecrets(config, session, config.projectId);
		return secrets.map((secret) => secret.key).sort();
	},
};

export const clearBitwardenSessions = () => sessions.clear();
