import type { onePasswordVaultConfigSchema } from "@dokploy/server/db/schema";
import type { z } from "zod";
import { onePasswordError, onePasswordSdk } from "./onepassword-sdk";
import { type VaultClient, vaultFetch } from "./types";

type OnePasswordConfig = z.infer<typeof onePasswordVaultConfigSchema>;

type Named = { id: string; name?: string; title?: string };
type ItemField = {
	id: string;
	label?: string;
	value?: string;
	section?: { id: string };
};
type Item = {
	id: string;
	title: string;
	fields?: ItemField[];
	sections?: { id: string; label?: string }[];
};

/** op://vault/item/field or op://vault/item/section/field, as the op CLI writes them. */
export const parseOnePasswordRef = (raw: string) => {
	const parts = raw.replace(/^op:\/\//, "").split("/");
	if (parts.length !== 3 && parts.length !== 4) {
		throw new Error(
			`Invalid 1Password reference "${raw}": expected vault/item/field or vault/item/section/field`,
		);
	}
	const [vault, item, ...rest] = parts as string[];
	const field = rest.at(-1) as string;
	const section = rest.length === 2 ? rest[0] : undefined;
	if (!vault || !item || !field) {
		throw new Error(`Invalid 1Password reference "${raw}"`);
	}
	return { vault, item, section, field };
};

const baseUrl = (config: OnePasswordConfig) =>
	(config.connectUrl ?? "").replace(/\/+$/, "");

const get = async <T>(config: OnePasswordConfig, path: string): Promise<T> => {
	const response = await vaultFetch(`${baseUrl(config)}${path}`, {
		headers: { Authorization: `Bearer ${config.token}` },
	});
	if (!response.ok) {
		const reason =
			response.status === 401
				? "the token was refused"
				: `status ${response.status}`;
		throw new Error(
			`1Password Connect: ${path.split("?")[0]} failed (${reason})`,
		);
	}
	return (await response.json()) as T;
};

const filter = (field: string, value: string) =>
	`?filter=${encodeURIComponent(`${field} eq "${value.replace(/"/g, '\\"')}"`)}`;

const findVault = async (config: OnePasswordConfig, nameOrId: string) => {
	const byName = await get<Named[]>(
		config,
		`/v1/vaults${filter("name", nameOrId)}`,
	);
	if (byName[0]) return byName[0].id;
	const all = await get<Named[]>(config, "/v1/vaults");
	const match = all.find((vault) => vault.id === nameOrId);
	if (!match) throw new Error(`1Password: no vault named "${nameOrId}"`);
	return match.id;
};

const findItem = async (
	config: OnePasswordConfig,
	vaultId: string,
	titleOrId: string,
) => {
	const byTitle = await get<Named[]>(
		config,
		`/v1/vaults/${vaultId}/items${filter("title", titleOrId)}`,
	);
	if (byTitle.length > 1) {
		throw new Error(
			`1Password: ${byTitle.length} items are titled "${titleOrId}"; use the item id`,
		);
	}
	const id = byTitle[0]?.id ?? titleOrId;
	return get<Item>(
		config,
		`/v1/vaults/${vaultId}/items/${encodeURIComponent(id)}`,
	);
};

export const pickOnePasswordField = (
	item: Item,
	fieldName: string,
	sectionName?: string,
) => {
	const sectionIds = sectionName
		? (item.sections ?? [])
				.filter((s) => s.id === sectionName || s.label === sectionName)
				.map((s) => s.id)
		: null;
	const candidates = (item.fields ?? []).filter(
		(f) =>
			(f.label === fieldName || f.id === fieldName) &&
			(!sectionIds || (f.section && sectionIds.includes(f.section.id))),
	);
	return candidates[0]?.value;
};

const connectClient: VaultClient<OnePasswordConfig> = {
	async getSecrets(config, refs) {
		const vaults = new Map<string, string>();
		const items = new Map<string, Item>();
		const result: Record<string, string> = {};
		for (const ref of refs) {
			const parsed = parseOnePasswordRef(ref);
			let vaultId = vaults.get(parsed.vault);
			if (!vaultId) {
				vaultId = await findVault(config, parsed.vault);
				vaults.set(parsed.vault, vaultId);
			}
			const itemKey = `${vaultId}/${parsed.item}`;
			let item = items.get(itemKey);
			if (!item) {
				item = await findItem(config, vaultId, parsed.item);
				items.set(itemKey, item);
			}
			const value = pickOnePasswordField(item, parsed.field, parsed.section);
			if (value !== undefined) result[ref] = value;
		}
		return result;
	},

	async testConnection(config) {
		await get<Named[]>(config, "/v1/vaults");
	},

	async listSecretNames(config) {
		const MAX_ITEMS = 50;
		const names: string[] = [];
		let fetched = 0;
		for (const vault of await get<Named[]>(config, "/v1/vaults")) {
			const list = await get<Named[]>(config, `/v1/vaults/${vault.id}/items`);
			for (const summary of list) {
				if (fetched >= MAX_ITEMS) return names;
				fetched++;
				const item = await get<Item>(
					config,
					`/v1/vaults/${vault.id}/items/${summary.id}`,
				).catch(() => null);
				for (const field of item?.fields ?? []) {
					if (!field.label || !field.value) continue;
					names.push(`${vault.name}/${item?.title}/${field.label}`);
				}
			}
		}
		return names;
	},
};

const sdkCall = async <T>(work: () => Promise<T>): Promise<T> => {
	try {
		return await work();
	} catch (error) {
		throw new Error(onePasswordError(error));
	}
};

/** Service accounts go through the 1Password SDK; no Connect server needed. */
const serviceAccountClient: VaultClient<OnePasswordConfig> = {
	async getSecrets(config, refs) {
		if (!refs.length) return {};
		return sdkCall(async () => {
			const op = await onePasswordSdk(config.token);
			const withScheme = refs.map((ref) =>
				ref.startsWith("op://") ? ref : `op://${ref}`,
			);
			const resolved = await op.secrets.resolveAll(withScheme);
			const result: Record<string, string> = {};
			refs.forEach((ref, index) => {
				const answer =
					resolved.individualResponses[withScheme[index] as string];
				if (answer?.content) result[ref] = answer.content.secret;
			});
			return result;
		});
	},

	async testConnection(config) {
		await sdkCall(async () => {
			const op = await onePasswordSdk(config.token);
			await op.vaults.list();
		});
	},

	async listSecretNames(config) {
		const MAX_ITEMS = 50;
		return sdkCall(async () => {
			const op = await onePasswordSdk(config.token);
			const names: string[] = [];
			let fetched = 0;
			for (const vault of await op.vaults.list({ decryptDetails: true })) {
				for (const summary of await op.items.list(vault.id)) {
					if (fetched >= MAX_ITEMS) return names;
					fetched++;
					const item = await op.items
						.get(vault.id, summary.id)
						.catch(() => null);
					for (const field of item?.fields ?? []) {
						if (!field.title || !field.value) continue;
						names.push(`${vault.title}/${item?.title}/${field.title}`);
					}
				}
			}
			return names;
		});
	},
};

const environmentVariables = (config: OnePasswordConfig) =>
	sdkCall(async () => {
		const op = await onePasswordSdk(config.token);
		const { variables } = await op.environments.getVariables(
			config.environmentId as string,
		);
		return Object.fromEntries(
			variables.map(({ name, value }) => [name, value]),
		);
	});

/** A 1Password Environment is a flat list of variables, read by name. */
const environmentClient: VaultClient<OnePasswordConfig> = {
	async getSecrets(config, refs) {
		if (!refs.length) return {};
		const variables = await environmentVariables(config);
		return Object.fromEntries(
			refs.flatMap((ref) =>
				variables[ref] === undefined ? [] : [[ref, variables[ref]]],
			),
		);
	},

	async testConnection(config) {
		await environmentVariables(config);
	},

	async listSecretNames(config) {
		return Object.keys(await environmentVariables(config));
	},
};

const pick = (config: OnePasswordConfig) => {
	if (config.authType !== "service-account") return connectClient;
	return config.environmentId ? environmentClient : serviceAccountClient;
};

export const onePasswordClient: VaultClient<OnePasswordConfig> = {
	getSecrets: (config, refs) => pick(config).getSecrets(config, refs),
	testConnection: (config) => pick(config).testConnection(config),
	listSecretNames: async (config) =>
		(await pick(config).listSecretNames?.(config)) ?? [],
};
