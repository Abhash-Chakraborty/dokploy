import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { armor, Decrypter, Encrypter } from "age-encryption";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { quote } from "shell-quote";
import { paths } from "../../../constants";
import { db } from "../../../db";
import {
	abhashSecret,
	abhashSecretMirror,
	applications,
	compose,
	libsql,
	mariadb,
	mongo,
	mysql,
	postgres,
	projects,
	redis,
	server,
	twoFactor,
} from "../../../db/schema";
import {
	betterAuthSecret,
	HARDCODED_LEGACY_SECRET,
} from "../../../lib/auth-secret";
import {
	ENCRYPTION_KEY_BACKUP_FILE,
	exportEncryptionKeys,
} from "../../../lib/encryption";
import { encryptionSecret } from "../../../lib/encryption-secret";
import { getS3Credentials } from "../../../utils/backups/utils";
import { execAsync } from "../../../utils/process/execAsync";
import { restoreWebServerBackup } from "../../../utils/restore/web-server";
import { getDokployUrl } from "../../admin";
import type { Destination } from "../../destination";
import { isAgeIdentity } from "../backup-crypt/age";
import { RECOVERY_FOLDER } from "../secret-mirror/r2-age";
import { keyringPath } from "../vault/keyring";

/**
 * Everything a fresh Dokploy needs, beyond the backup itself, to read what the
 * backup holds. Sealed to the master key and written next to each backup, so
 * a restore needs only the bucket and that key.
 */
export type KeyBundle = {
	format: "dokploy-key-bundle";
	version: 1;
	createdAt: string;
	dokployUrl: string;
	backupFile: string | null;
	keys: {
		authSecret: string | null;
		encryptionKey: string | null;
		databaseKeys: string | null;
		vaultKeyring: string | null;
		/** Set when the destination encrypts backups, so a restore can read them. */
		backupEncryptionKey: string | null;
	};
	summary: {
		projects: number;
		services: number;
		servers: number;
		secrets: number;
	} | null;
};

export const BUNDLE_SUFFIX = ".keys.age";

/**
 * The bundle sits beside the backup object; encrypted backups end in .bin
 * (rclone crypt) or .age.
 */
export const bundlePathFor = (backupPath: string) =>
	`${backupPath.replace(/\.(bin|age)$/, "")}${BUNDLE_SUFFIX}`;

export { isAgeIdentity };

export const sealBundle = async (bundle: KeyBundle, recipient: string) => {
	const encrypter = new Encrypter();
	encrypter.addRecipient(recipient.trim());
	return armor.encode(await encrypter.encrypt(JSON.stringify(bundle)));
};

export class WrongMasterKey extends Error {
	constructor() {
		super(
			"That master key doesn't open this backup. Check you copied the whole key, starting with AGE-SECRET-KEY-1.",
		);
	}
}

/** Reads a bundle, or the older one-item copy from the recovery folder. */
export const openBundle = async (
	identity: string,
	armored: string,
): Promise<KeyBundle> => {
	if (!isAgeIdentity(identity)) throw new WrongMasterKey();
	let text: string;
	try {
		// Inside the try: age's own errors quote the key they were given.
		const decrypter = new Decrypter();
		decrypter.addIdentity(identity.trim());
		text = await decrypter.decrypt(armor.decode(armored.trim()), "text");
	} catch {
		throw new WrongMasterKey();
	}
	const parsed = JSON.parse(text);
	if (parsed?.format === "dokploy-key-bundle") return parsed as KeyBundle;
	// The recovery item the bucket copy keeps in dokploy-recovery/: same keys,
	// no counts, and no backup encryption key.
	const fields = (parsed?.fields ?? {}) as Record<string, string>;
	return {
		format: "dokploy-key-bundle",
		version: 1,
		createdAt: "",
		dokployUrl: fields.dokploy_url ?? "",
		backupFile: null,
		keys: {
			authSecret: fields.auth_secret ?? null,
			encryptionKey: fields.encryption_key ?? null,
			databaseKeys: fields.database_keys ?? null,
			vaultKeyring: fields.vault_keyring ?? null,
			backupEncryptionKey: null,
		},
		summary: null,
	};
};

const countAll = async () => {
	const counts = await Promise.all([
		db.$count(projects),
		db.$count(applications),
		db.$count(compose),
		db.$count(postgres),
		db.$count(mysql),
		db.$count(mariadb),
		db.$count(mongo),
		db.$count(redis),
		db.$count(libsql),
		db.$count(server),
		db.$count(abhashSecret),
	]);
	const [projectCount, ...rest] = counts;
	const secrets = rest.pop() ?? 0;
	const servers = rest.pop() ?? 0;
	return {
		projects: projectCount ?? 0,
		services: rest.reduce((sum, n) => sum + n, 0),
		servers,
		secrets,
	};
};

export const buildKeyBundle = async (
	destination: Destination,
	backupFile: string | null,
): Promise<KeyBundle> => {
	const keyring = keyringPath();
	return {
		format: "dokploy-key-bundle",
		version: 1,
		createdAt: new Date().toISOString(),
		dokployUrl: await getDokployUrl(),
		backupFile,
		keys: {
			authSecret:
				betterAuthSecret === HARDCODED_LEGACY_SECRET ? null : betterAuthSecret,
			encryptionKey: encryptionSecret ?? null,
			databaseKeys: exportEncryptionKeys() || null,
			vaultKeyring: fs.existsSync(keyring)
				? fs.readFileSync(keyring, "utf8")
				: null,
			backupEncryptionKey: destination.encryptionEnabled
				? (destination.encryptionKey ?? null)
				: null,
		},
		summary: await countAll(),
	};
};

/**
 * The master public key, if recovery is set up. It lives on the bucket copy,
 * so turning recovery on is one step and the two can't disagree.
 */
export const recoveryRecipient = async (destinationId?: string) => {
	const rows = await db.query.abhashSecretMirror.findMany({
		where: and(
			eq(abhashSecretMirror.enabled, true),
			isNotNull(abhashSecretMirror.ageRecipient),
			isNotNull(abhashSecretMirror.destinationId),
		),
		columns: { ageRecipient: true, destinationId: true },
		orderBy: desc(abhashSecretMirror.updatedAt),
	});
	const match =
		rows.find((row) => row.destinationId === destinationId) ?? rows[0];
	return match?.ageRecipient ?? null;
};

const s3 = (destination: Destination, objectPath: string) =>
	quote([`:s3:${destination.bucket}/${objectPath}`]);

const flags = (destination: Destination) =>
	getS3Credentials(destination).join(" ");

const rcloneReason = (error: unknown) => {
	const lines = String((error as { stderr?: string } | undefined)?.stderr ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	return (
		[...lines].reverse().find((line) => /ERROR|Failed/i.test(line)) ??
		lines.at(-1) ??
		(error instanceof Error ? error.message : String(error))
	);
};

/**
 * Seals the keys beside a backup that was just uploaded. Returns false when
 * recovery isn't set up. The backup is already safe by then, so a failure
 * here is reported, not thrown.
 */
export const sealBackupKeys = async (
	destination: Destination,
	backupPath: string,
): Promise<boolean> => {
	const recipient = await recoveryRecipient(destination.destinationId);
	if (!recipient) return false;
	const bundle = await buildKeyBundle(destination, path.basename(backupPath));
	const dir = await mkdtemp(join(tmpdir(), "dokploy-keys-"));
	try {
		const file = join(dir, "bundle.age");
		await writeFile(file, await sealBundle(bundle, recipient), { mode: 0o600 });
		await execAsync(
			`rclone copyto ${flags(destination)} ${quote([file])} ${s3(destination, bundlePathFor(backupPath))}`,
			{ timeout: 120_000 },
		);
		return true;
	} catch (error) {
		throw new Error(`Could not write the key bundle: ${rcloneReason(error)}`);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
};

/** What the restore wizard asks for: just enough to reach the bucket. */
export type BucketInput = {
	provider: string | null;
	endpoint: string;
	region: string;
	bucket: string;
	accessKey: string;
	secretAccessKey: string;
};

const asDestination = (
	bucket: BucketInput,
	backupEncryptionKey: string | null = null,
) =>
	({
		destinationId: "restore",
		name: "restore",
		provider: bucket.provider || null,
		endpoint: bucket.endpoint.trim(),
		region: bucket.region.trim(),
		bucket: bucket.bucket.trim(),
		accessKey: bucket.accessKey.trim(),
		secretAccessKey: bucket.secretAccessKey.trim(),
		additionalFlags: [],
		encryptionEnabled: Boolean(backupEncryptionKey),
		encryptionKey: backupEncryptionKey,
	}) as unknown as Destination;

export type RestorableBackup = {
	path: string;
	size: number;
	modifiedAt: string;
	/** Has its own key bundle; otherwise the newest one in dokploy-recovery/ is used. */
	sealed: boolean;
};

/** Pairs Dokploy backups with their bundles, newest first. */
export const pairBackups = (
	objects: { Path: string; Size: number; ModTime: string }[],
): RestorableBackup[] => {
	const bundles = new Set(
		objects.filter((o) => o.Path.endsWith(BUNDLE_SUFFIX)).map((o) => o.Path),
	);
	return objects
		.filter((o) => /\.zip(\.bin|\.age)?$/.test(o.Path))
		.filter((o) => !o.Path.startsWith(`${RECOVERY_FOLDER}/`))
		.map((o) => ({
			path: o.Path,
			size: o.Size,
			modifiedAt: o.ModTime,
			sealed: bundles.has(bundlePathFor(o.Path)),
		}))
		.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
};

export const listRestorableBackups = async (bucket: BucketInput) => {
	const destination = asDestination(bucket);
	try {
		const { stdout } = await execAsync(
			`rclone lsjson -R --files-only --no-mimetype --include ${quote(["*.zip"])} --include ${quote(["*.zip.bin"])} --include ${quote(["*.zip.age"])} --include ${quote([`*${BUNDLE_SUFFIX}`])} --include ${quote([`${RECOVERY_FOLDER}/recovery.json.age`])} ${flags(destination)} ${s3(destination, "")}`,
			{ timeout: 120_000, maxBuffer: 32 * 1024 * 1024 },
		);
		const objects = JSON.parse(stdout || "[]");
		return {
			backups: pairBackups(objects),
			hasLatestKeys: objects.some(
				(o: { Path: string }) =>
					o.Path === `${RECOVERY_FOLDER}/recovery.json.age`,
			),
		};
	} catch (error) {
		throw new Error(`Could not read the bucket: ${rcloneReason(error)}`);
	}
};

const readObject = async (destination: Destination, objectPath: string) => {
	try {
		const { stdout } = await execAsync(
			`rclone cat ${flags(destination)} ${s3(destination, objectPath)}`,
			{ timeout: 60_000 },
		);
		return stdout;
	} catch {
		return null;
	}
};

/** Opens the bundle for a backup, falling back to the newest bucket copy. */
export const readBundle = async (
	bucket: BucketInput,
	backupPath: string,
	identity: string,
) => {
	const destination = asDestination(bucket);
	const own = await readObject(destination, bundlePathFor(backupPath));
	if (own) {
		return {
			bundle: await openBundle(identity, own),
			source: "backup" as const,
		};
	}
	const latest = await readObject(
		destination,
		`${RECOVERY_FOLDER}/recovery.json.age`,
	);
	if (!latest) {
		throw new Error(
			"This backup has no key bundle and the bucket has no recovery copy, so its secrets can't be opened.",
		);
	}
	return {
		bundle: await openBundle(identity, latest),
		source: "latest" as const,
	};
};

const writeFileAtomic = (file: string, body: string, mode: number) => {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, body, { mode });
	fs.renameSync(tmp, file);
};

/**
 * Two-factor secrets are encrypted with the auth secret. A new server has a
 * new one, so they are re-encrypted with it; otherwise anyone with two-factor
 * on could not sign in after the restore.
 */
export const rewrapTwoFactor = async (oldSecret: string, newSecret: string) => {
	if (oldSecret === newSecret) return 0;
	const swap = async (value: string) => {
		try {
			const plain = await symmetricDecrypt({ key: oldSecret, data: value });
			return await symmetricEncrypt({ key: newSecret, data: plain });
		} catch {
			// Not encrypted with the old secret (or stored plain): leave it.
			return value;
		}
	};
	const rows = await db.select().from(twoFactor);
	for (const row of rows) {
		await db
			.update(twoFactor)
			.set({
				secret: await swap(row.secret),
				backupCodes: await swap(row.backupCodes),
			})
			.where(eq(twoFactor.id, row.id));
	}
	return rows.length;
};

/** Puts the keys where Dokploy reads them. Both readers notice a new file. */
export const placeKeys = async (bundle: KeyBundle) => {
	const { BASE_PATH } = paths();
	const placed: string[] = [];
	if (bundle.keys.databaseKeys) {
		// Read as a decrypt fallback by lib/encryption, the same file a backup
		// made with "include encryption key" restores.
		const file = join(BASE_PATH, ENCRYPTION_KEY_BACKUP_FILE);
		const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
		const lines = [
			...new Set(
				[...existing.split("\n"), ...bundle.keys.databaseKeys.split("\n")]
					.map((line) => line.trim())
					.filter(Boolean),
			),
		];
		writeFileAtomic(file, `${lines.join("\n")}\n`, 0o600);
		placed.push("database keys");
	}
	if (bundle.keys.vaultKeyring) {
		writeFileAtomic(keyringPath(), bundle.keys.vaultKeyring, 0o400);
		placed.push("vault keyring");
	}
	if (bundle.keys.authSecret) {
		const count = await rewrapTwoFactor(
			bundle.keys.authSecret,
			betterAuthSecret,
		);
		if (count) placed.push(`two-factor sign-in for ${count} account(s)`);
	}
	return placed;
};

type RestoreRun = {
	status: "running" | "done" | "error";
	lines: string[];
	error: string | null;
	startedAt: number;
};

const shared = globalThis as unknown as {
	__abhashRestore?: Map<string, RestoreRun>;
};
shared.__abhashRestore ??= new Map();
const runs = shared.__abhashRestore;

export const restoreProgress = (restoreId: string) =>
	runs.get(restoreId) ?? null;

export const restoreRunning = () =>
	[...runs.values()].some((run) => run.status === "running");

/**
 * Restores a backup with nothing but the bucket and the master key. Runs in
 * the background; the restore replaces the database, which also ends the
 * session that started it, so progress is read by an unguessable id.
 */
export const startRestore = async (input: {
	bucket: BucketInput;
	backupPath: string;
	identity: string;
}) => {
	if (restoreRunning()) throw new Error("A restore is already running");
	// Checked before anything is touched: a wrong key must not wipe the server.
	const { bundle } = await readBundle(
		input.bucket,
		input.backupPath,
		input.identity,
	);
	const restoreId = randomBytes(18).toString("base64url");
	const run: RestoreRun = {
		status: "running",
		lines: [],
		error: null,
		startedAt: Date.now(),
	};
	runs.set(restoreId, run);
	const emit = (line: string) => {
		run.lines.push(line);
		if (run.lines.length > 400) run.lines.splice(0, run.lines.length - 400);
	};
	void (async () => {
		try {
			emit("Opened the key bundle with your master key");
			await restoreWebServerBackup(
				asDestination(input.bucket, bundle.keys.backupEncryptionKey),
				input.backupPath,
				emit,
				input.identity,
			);
			const placed = await placeKeys(bundle);
			emit(`Put back: ${placed.join(", ") || "nothing else was needed"}`);
			run.status = "done";
		} catch (error) {
			run.error = error instanceof Error ? error.message : String(error);
			run.status = "error";
		}
	})();
	return { restoreId };
};
