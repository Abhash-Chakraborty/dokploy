import type { ItemCategory, ItemField, ItemFieldType } from "@1password/sdk";
import type { z } from "zod";
import type { onePasswordVaultConfigSchema } from "../../../db/schema";
import {
	onePasswordError,
	onePasswordSdk,
} from "../../../utils/vault/onepassword-sdk";
import type { MirrorItem } from "./items";
import type { MirrorWriter } from "./types";

type OnePasswordConfig = z.infer<typeof onePasswordVaultConfigSchema>;

const SECTION = { id: "dokploy", title: "Dokploy" };
const SECURE_NOTE = "SecureNote" as ItemCategory;

const client = (config: OnePasswordConfig) => {
	if (config.authType !== "service-account") {
		throw new Error(
			"Keeping a copy in 1Password needs a service account token. Edit this provider and switch it to a service account.",
		);
	}
	return onePasswordSdk(config.token);
};

const toFields = (item: MirrorItem): ItemField[] =>
	item.fields.map((field) => ({
		id: field.id,
		title: field.label,
		sectionId: SECTION.id,
		// String values keep this file free of the SDK's runtime enums, which
		// load its WebAssembly core.
		fieldType: (field.concealed ? "Concealed" : "Text") as ItemFieldType,
		value: field.value,
	}));

const isNotFound = (error: unknown) =>
	/not found|does not exist|no item/i.test(
		error instanceof Error ? error.message : String(error),
	);

const wrap = async <T>(work: () => Promise<T>): Promise<T> => {
	try {
		return await work();
	} catch (error) {
		throw new Error(onePasswordError(error));
	}
};

export const onePasswordWriter: MirrorWriter<OnePasswordConfig> = {
	async listTargets(config) {
		return wrap(async () => {
			const op = await client(config);
			const vaults = await op.vaults.list({ decryptDetails: true });
			return vaults
				.map((vault) => ({ id: vault.id, name: vault.title }))
				.sort((a, b) => a.name.localeCompare(b.name));
		});
	},

	async testWrite(config, target) {
		await wrap(async () => {
			const op = await client(config);
			const item = await op.items.create({
				vaultId: target,
				title: "Dokploy write test",
				category: SECURE_NOTE,
				notes:
					"Dokploy checks that it can write here. It deletes this item right away.",
			});
			await op.items.delete(target, item.id);
		});
	},

	async upsert(config, target, item, remoteId) {
		return wrap(async () => {
			const op = await client(config);
			if (remoteId) {
				try {
					const current = await op.items.get(target, remoteId);
					const saved = await op.items.put({
						...current,
						title: item.title,
						notes: item.notes,
						tags: item.tags,
						sections: [SECTION],
						fields: toFields(item),
					});
					return saved.id;
				} catch (error) {
					// Deleted by hand in 1Password: write it again as a new item.
					if (!isNotFound(error)) throw error;
				}
			}
			const created = await op.items.create({
				vaultId: target,
				title: item.title,
				category: SECURE_NOTE,
				notes: item.notes,
				tags: item.tags,
				sections: [SECTION],
				fields: toFields(item),
			});
			return created.id;
		});
	},

	async remove(config, target, remoteId) {
		await wrap(async () => {
			const op = await client(config);
			try {
				// Archived, not deleted: a person can still get it back in 1Password.
				await op.items.archive(target, remoteId);
			} catch (error) {
				if (!isNotFound(error)) throw error;
			}
		});
	},
};
