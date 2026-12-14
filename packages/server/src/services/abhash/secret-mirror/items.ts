import { createHmac } from "node:crypto";
import fs from "node:fs";
import { eq, inArray } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashSecret,
	destinations,
	environments,
	projects,
} from "../../../db/schema";
import {
	betterAuthSecret,
	HARDCODED_LEGACY_SECRET,
} from "../../../lib/auth-secret";
import { exportEncryptionKeys } from "../../../lib/encryption";
import { encryptionSecret } from "../../../lib/encryption-secret";
import { getDokployUrl } from "../../admin";
import { hasKeyring, keyringPath, readSecretValue } from "../vault";

export type MirrorField = {
	id: string;
	label: string;
	value: string;
	concealed: boolean;
};

/** One item as Dokploy wants it at the provider, whichever provider it is. */
export type MirrorItem = {
	key: string;
	title: string;
	notes: string;
	tags: string[];
	fields: MirrorField[];
};

export const MIRROR_TAG = "Dokploy";

const NOT_HERE =
	"Copied by Dokploy. Edit it in Dokploy: changes made here are overwritten on the next change.";

const field = (
	id: string,
	label: string,
	value: string | null | undefined,
	concealed = false,
): MirrorField[] => (value ? [{ id, label, value, concealed }] : []);

/**
 * What a person needs after losing the Dokploy server: the keys that decrypt
 * the database backup and the vault, and the steps to put them back.
 */
export const recoveryItem = (input: {
	dokployUrl: string;
	keyring: string | null;
	authSecret: string | null;
	encryptionKey: string | null;
	databaseKeys: string | null;
}): MirrorItem => {
	const host = input.dokployUrl.replace(/^https?:\/\//, "");
	return {
		key: "recovery",
		title: `Dokploy recovery keys (${host})`,
		tags: [MIRROR_TAG, `${MIRROR_TAG}/recovery`],
		notes: [
			"Keys to restore this Dokploy from its backups. Without them the backup restores, but vault secrets and encrypted settings can't be read.",
			"",
			"1. Install Dokploy on the new server.",
			"2. Put the auth secret into the Docker secret dokploy_auth_secret, so sign-ins and two-factor codes keep working. If this item has an encryption key, give it to Dokploy as ENCRYPTION_KEY the same way.",
			"3. Save the database keys as /etc/dokploy/encryption.key and the vault keyring as /etc/dokploy/abhash/vault-keyring.json, both owned by root, mode 400.",
			"4. Restore the Dokploy backup from the backup storage item in this vault.",
			"",
			NOT_HERE,
		].join("\n"),
		fields: [
			...field("dokploy_url", "Dokploy URL", input.dokployUrl),
			...field("vault_keyring", "Vault keyring", input.keyring, true),
			...field("database_keys", "Database keys", input.databaseKeys, true),
			...field("auth_secret", "Auth secret", input.authSecret, true),
			...field("encryption_key", "Encryption key", input.encryptionKey, true),
		],
	};
};

export const destinationItem = (
	destination: typeof destinations.$inferSelect,
): MirrorItem => ({
	key: `destination:${destination.destinationId}`,
	title: `Dokploy backup storage: ${destination.name}`,
	tags: [MIRROR_TAG, `${MIRROR_TAG}/backups`],
	notes: [
		"Where Dokploy writes its backups, with the keys to read them back.",
		"",
		NOT_HERE,
	].join("\n"),
	fields: [
		...field("provider", "Provider", destination.provider),
		...field("endpoint", "Endpoint", destination.endpoint),
		...field("bucket", "Bucket", destination.bucket),
		...field("region", "Region", destination.region),
		...field("access_key", "Access key ID", destination.accessKey, true),
		...field(
			"secret_key",
			"Secret access key",
			destination.secretAccessKey,
			true,
		),
		...(destination.encryptionEnabled
			? field(
					"backup_encryption_key",
					"Backup encryption key",
					destination.encryptionKey,
					true,
				)
			: []),
	],
});

export type ScopeLabel = { label: string; project?: string };

export const secretItem = (
	secret: typeof abhashSecret.$inferSelect,
	value: string,
	scope: ScopeLabel,
): MirrorItem => ({
	key: `secret:${secret.id}`,
	title: `${secret.name} (${scope.label})`,
	tags: [
		MIRROR_TAG,
		...(scope.project ? [`${MIRROR_TAG}/${scope.project}`] : []),
		...secret.tags.map((tag) => `${MIRROR_TAG}/${tag}`),
	],
	notes: [secret.description, NOT_HERE].filter(Boolean).join("\n\n"),
	fields: [
		{ id: "value", label: secret.name, value, concealed: true },
		{ id: "scope", label: "Scope", value: scope.label, concealed: false },
	],
});

/**
 * Keyed with the auth secret, which never sits in the database, so a stored
 * digest can't be used to guess a value.
 */
export const itemDigest = (item: MirrorItem) =>
	createHmac("sha256", `${betterAuthSecret}:secret-mirror`)
		.update(JSON.stringify([item.title, item.notes, item.tags, item.fields]))
		.digest("hex");

const scopeLabels = async (secrets: (typeof abhashSecret.$inferSelect)[]) => {
	const projectIds = secrets
		.filter((s) => s.scopeType === "project")
		.map((s) => s.scopeId);
	const environmentIds = secrets
		.filter((s) => s.scopeType === "environment")
		.map((s) => s.scopeId);
	const envRows = environmentIds.length
		? await db.query.environments.findMany({
				where: inArray(environments.environmentId, environmentIds),
				columns: { environmentId: true, name: true, projectId: true },
			})
		: [];
	const allProjectIds = [
		...new Set([...projectIds, ...envRows.map((e) => e.projectId)]),
	];
	const projectRows = allProjectIds.length
		? await db.query.projects.findMany({
				where: inArray(projects.projectId, allProjectIds),
				columns: { projectId: true, name: true },
			})
		: [];
	const projectName = new Map(projectRows.map((p) => [p.projectId, p.name]));
	const env = new Map(envRows.map((e) => [e.environmentId, e]));
	return (secret: typeof abhashSecret.$inferSelect): ScopeLabel => {
		if (secret.scopeType === "project") {
			const name = projectName.get(secret.scopeId) ?? secret.scopeId;
			return { label: name, project: name };
		}
		if (secret.scopeType === "environment") {
			const row = env.get(secret.scopeId);
			const project = row
				? (projectName.get(row.projectId) ?? row.projectId)
				: undefined;
			return {
				label: row ? `${project} / ${row.name}` : secret.scopeId,
				project,
			};
		}
		return { label: "organization" };
	};
};

export const buildMirrorItems = async (mirror: {
	organizationId: string;
	includeRecovery: boolean;
	includeSecrets: boolean;
}): Promise<MirrorItem[]> => {
	const items: MirrorItem[] = [];
	if (mirror.includeRecovery) {
		items.push(
			recoveryItem({
				dokployUrl: await getDokployUrl(),
				keyring: hasKeyring() ? fs.readFileSync(keyringPath(), "utf8") : null,
				authSecret:
					betterAuthSecret === HARDCODED_LEGACY_SECRET
						? null
						: betterAuthSecret,
				encryptionKey: encryptionSecret ?? null,
				databaseKeys: exportEncryptionKeys() || null,
			}),
		);
		const rows = await db.query.destinations.findMany({
			where: eq(destinations.organizationId, mirror.organizationId),
		});
		items.push(...rows.map(destinationItem));
	}
	if (mirror.includeSecrets) {
		const secrets = await db.query.abhashSecret.findMany({
			where: eq(abhashSecret.organizationId, mirror.organizationId),
		});
		const label = await scopeLabels(secrets);
		for (const secret of secrets) {
			if (!secret.currentVersion) continue;
			items.push(
				secretItem(secret, await readSecretValue(secret), label(secret)),
			);
		}
	}
	return items;
};
