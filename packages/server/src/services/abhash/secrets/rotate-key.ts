import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { paths } from "../../../constants";
import { db } from "../../../db";
import {
	decryptionKeyring,
	decryptWithKeys,
	ENCRYPTION_KEYRING_FILE,
	encryptWithKey,
	isEncrypted,
} from "../../../lib/encryption";
import { CREDENTIAL_COLUMNS } from "../vault/credentials";
import { emitVaultChange } from "../vault/events";
import { hasKeyring } from "../vault/keyring";
import { rotateMasterKey } from "../vault/secrets";

/** Every column written through `encryptedText`, plus credential columns once encrypted. */
export const ENCRYPTED_COLUMNS: {
	table: string;
	pk: string;
	columns: string[];
	json?: boolean;
}[] = [
	{
		table: "application",
		pk: "applicationId",
		columns: [
			"env",
			"previewEnv",
			"previewBuildArgs",
			"previewBuildSecrets",
			"buildArgs",
			"buildSecrets",
		],
	},
	{ table: "compose", pk: "composeId", columns: ["env"] },
	{ table: "postgres", pk: "postgresId", columns: ["env"] },
	{ table: "mysql", pk: "mysqlId", columns: ["env"] },
	{ table: "mariadb", pk: "mariadbId", columns: ["env"] },
	{ table: "mongo", pk: "mongoId", columns: ["env"] },
	{ table: "redis", pk: "redisId", columns: ["env"] },
	{ table: "libsql", pk: "libsqlId", columns: ["env"] },
	{ table: "project", pk: "projectId", columns: ["env"] },
	{ table: "environment", pk: "environmentId", columns: ["env"] },
	{ table: "destination", pk: "destinationId", columns: ["encryptionKey"] },
	{ table: "ssh-key", pk: "sshKeyId", columns: ["privateKey"] },
	{ table: "sandbox", pk: "sandboxId", columns: ["envVars"] },
	{
		table: "telemetryProvider",
		pk: "telemetryProviderId",
		columns: ["endpoint", "apiKey", "apiSecret"],
	},
	{ table: "abhash_org_variables", pk: "organization_id", columns: ["env"] },
	...CREDENTIAL_COLUMNS,
];

const ident = (name: string) => sql.raw(`"${name.replace(/"/g, '""')}"`);

// A jsonb credential holds its ciphertext as a JSON string.
const cipherColumn = (column: string, json?: boolean) =>
	json ? sql`(${ident(column)} #>> '{}')` : sql`${ident(column)}::text`;

/**
 * Decrypts with any known key and encrypts again with `next`. Values that are
 * not encrypted, or already under `next`, come back unchanged (null).
 */
export const reencrypt = (
	value: string,
	oldKeys: Buffer[],
	next: Buffer,
): string | null => {
	if (!value || !isEncrypted(value)) return null;
	if (decryptWithKeys(value, [next]) !== null) return null;
	const plain = decryptWithKeys(value, oldKeys);
	if (plain === null) {
		throw new Error(
			"A stored value can't be decrypted with any known key; rotation stopped and nothing changed",
		);
	}
	return encryptWithKey(plain, next);
};

const keyringFile = () => path.join(paths().BASE_PATH, ENCRYPTION_KEYRING_FILE);

const writeKeyring = (keys: Buffer[]) => {
	const file = keyringFile();
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, `${keys.map((k) => k.toString("hex")).join("\n")}\n`, {
		mode: 0o600,
	});
	fs.renameSync(tmp, file);
	emitVaultChange({ organizationId: null, kind: "keyring" });
};

const readKeyringFile = (): Buffer[] => {
	try {
		return fs
			.readFileSync(keyringFile(), "utf8")
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean)
			.map((hex) => Buffer.from(hex, "hex"));
	} catch {
		return [];
	}
};

const tableExists = async (table: string) => {
	const rows = await db.execute<{ exists: boolean }>(
		sql`SELECT to_regclass(${`"${table}"`}) IS NOT NULL AS exists`,
	);
	return !!rows[0]?.exists;
};

export type RotationPreview = {
	values: number;
	columns: { table: string; column: string; values: number }[];
	vaultKeys: boolean;
};

/** The dry run: how many stored values a rotation would rewrite. */
export const previewKeyRotation = async (): Promise<RotationPreview> => {
	const columns: RotationPreview["columns"] = [];
	for (const entry of ENCRYPTED_COLUMNS) {
		if (!(await tableExists(entry.table))) continue;
		for (const column of entry.columns) {
			const rows = await db.execute<{ count: string }>(sql`
				SELECT count(*)::text AS count FROM ${ident(entry.table)}
				WHERE ${cipherColumn(column, entry.json)} LIKE 'enc:v1:%'`);
			const values = Number(rows[0]?.count ?? 0);
			if (values > 0) columns.push({ table: entry.table, column, values });
		}
	}
	return {
		values: columns.reduce((sum, c) => sum + c.values, 0),
		columns,
		vaultKeys: hasKeyring(),
	};
};

/**
 * Generates a new key and rewrites every encrypted value under it in one
 * transaction. The new key is added to the keyring file as decrypt-only
 * first, so a crash at any point leaves every value readable; it becomes the
 * active key only after the transaction commits. The previous file key stays
 * decrypt-only for values other requests wrote meanwhile; older ones go.
 */
export const rotateEncryptionKey = async () => {
	const oldKeys = decryptionKeyring();
	const previousFile = readKeyringFile();
	const next = randomBytes(32);
	writeKeyring(
		previousFile.length
			? [...previousFile, next]
			: [oldKeys[0] as Buffer, next],
	);
	let rewritten = 0;
	try {
		await db.transaction(async (tx) => {
			for (const entry of ENCRYPTED_COLUMNS) {
				if (!(await tableExists(entry.table))) continue;
				for (const column of entry.columns) {
					const rows = await tx.execute<{ pk: string; value: string }>(sql`
						SELECT ${ident(entry.pk)}::text AS pk, ${cipherColumn(column, entry.json)} AS value
						FROM ${ident(entry.table)}
						WHERE ${cipherColumn(column, entry.json)} LIKE 'enc:v1:%'`);
					for (const row of rows) {
						const value = reencrypt(row.value, oldKeys, next);
						if (value === null) continue;
						await tx.execute(sql`
							UPDATE ${ident(entry.table)}
							SET ${ident(column)} = ${entry.json ? sql`to_jsonb(${value}::text)` : sql`${value}`}
							WHERE ${ident(entry.pk)}::text = ${row.pk}`);
						rewritten++;
					}
				}
			}
		});
	} catch (error) {
		if (previousFile.length) writeKeyring(previousFile);
		else fs.rmSync(keyringFile(), { force: true });
		throw error;
	}
	writeKeyring(previousFile[0] ? [next, previousFile[0]] : [next]);
	const vault = hasKeyring() ? await rotateMasterKey() : null;
	return { rewritten, vaultRewrapped: vault?.rewrapped ?? 0 };
};
