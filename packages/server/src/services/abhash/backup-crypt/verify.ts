import path from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { quote } from "shell-quote";
import { paths } from "../../../constants";
import { db } from "../../../db";
import { abhashBackupVerification } from "../../../db/schema";
import { redactRcloneCredentials } from "../../../utils/backups/redact";
import {
	getBackupFilesInclude,
	getBackupFolder,
	getComposeContainerCommand,
	getDownloadRemote,
	getRcloneFlags,
	getS3Credentials,
	getServiceContainerCommand,
	normalizeS3Path,
} from "../../../utils/backups/utils";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { runRestoreDrill } from "../../../utils/restore/run-drill";
import { getVolumeServiceAppName } from "../../../utils/volume-backups/backup";
import { type BackupSchedule, findBackupById } from "../../backup";
import { type Destination, findDestinationById } from "../../destination";
import { findVolumeBackupById } from "../../volume-backups";
import {
	ageDecryptStage,
	BackupKeyRequired,
	headCommand,
	isSealedBackup,
	requireBackupKey,
	WrongBackupKey,
} from "./age";
import { runBashScript, runSealedScript } from "./run";

type VolumeBackup = Awaited<ReturnType<typeof findVolumeBackupById>>;

export type VerifyTarget =
	| {
			kind: "backup";
			backup: BackupSchedule;
			destination: Destination;
			serverId: string | null;
			folder: string;
			include: string;
	  }
	| {
			kind: "volume";
			volumeBackup: VolumeBackup;
			destination: Destination;
			serverId: string | null;
			folder: string;
			include: string;
	  };

export type LatestBackup = {
	path: string;
	name: string;
	size: number;
	modifiedAt: string;
};

export type VerifyOutcome = {
	passed: boolean;
	detail: string;
	file: string | null;
	durationMs: number;
};

const backupServerId = (backup: BackupSchedule) =>
	backup.postgres?.serverId ??
	backup.mysql?.serverId ??
	backup.mariadb?.serverId ??
	backup.mongo?.serverId ??
	backup.libsql?.serverId ??
	backup.compose?.serverId ??
	null;

export const volumeServerId = (volumeBackup: VolumeBackup) =>
	volumeBackup.application?.serverId ?? volumeBackup.compose?.serverId ?? null;

export const volumeBackupInclude = (volumeName: string) =>
	`${volumeName}-*.{tar,tar.bin,tar.age}`;

export const backupTarget = async (backupId: string): Promise<VerifyTarget> => {
	const backup = await findBackupById(backupId);
	return {
		kind: "backup",
		backup,
		destination: await findDestinationById(backup.destinationId),
		serverId: backupServerId(backup),
		folder: getBackupFolder(backup),
		include: getBackupFilesInclude(backup),
	};
};

export const volumeTarget = async (
	volumeBackupId: string,
): Promise<VerifyTarget> => {
	const volumeBackup = await findVolumeBackupById(volumeBackupId);
	return {
		kind: "volume",
		volumeBackup,
		destination: await findDestinationById(volumeBackup.destinationId),
		serverId: volumeServerId(volumeBackup),
		folder: `${normalizeS3Path(volumeBackup.prefix || "")}${getVolumeServiceAppName(volumeBackup)}/`,
		include: volumeBackupInclude(volumeBackup.volumeName),
	};
};

const lastLine = (error: unknown) => {
	const stderr = String(
		(error as { stderr?: string } | undefined)?.stderr ?? "",
	);
	const lines = stderr
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	const line =
		[...lines].reverse().find((l) => /error|failed|denied|no such/i.test(l)) ??
		lines.at(-1) ??
		(error instanceof Error ? error.message : String(error));
	return redactRcloneCredentials(line).slice(0, 300);
};

const runList = (serverId: string | null, command: string) =>
	serverId
		? execAsyncRemote(serverId, command)
		: execAsync(command, { maxBuffer: 32 * 1024 * 1024 });

/** The newest backup object for a target, or null when there is none. */
export const latestBackupFile = async (
	target: Pick<VerifyTarget, "destination" | "folder" | "include" | "serverId">,
): Promise<LatestBackup | null> => {
	const { destination, folder, include, serverId } = target;
	const command = `rclone lsjson ${getS3Credentials(destination).join(" ")} --files-only --no-mimetype --use-server-modtime --include ${quote([include])} ${quote([`:s3:${destination.bucket}/${folder}`])}`;
	let stdout: string;
	try {
		({ stdout } = await runList(serverId, command));
	} catch (error) {
		if (/directory not found|object not found/i.test(lastLine(error))) {
			return null;
		}
		throw new Error(`Could not list the backups: ${lastLine(error)}`);
	}
	const files = JSON.parse(stdout || "[]") as {
		Path: string;
		Name: string;
		Size: number;
		ModTime?: string;
	}[];
	const newest = files
		.map((file) => ({ file, time: Date.parse(file.ModTime ?? "") || 0 }))
		.sort((a, b) => b.time - a.time)[0]?.file;
	if (!newest) return null;
	return {
		path: `${folder}${newest.Path}`,
		name: newest.Name,
		size: newest.Size,
		modifiedAt: newest.ModTime ?? "",
	};
};

/** Pulls a backup down, opening it if it is sealed; for use inside a script. */
const fetchCommand = (destination: Destination, objectPath: string) => {
	const remote = getDownloadRemote(destination, objectPath);
	const flags = getRcloneFlags(destination, remote);
	return {
		remote,
		flags,
		stream: `rclone cat ${flags.join(" ")} ${quote([remote])}${isSealedBackup(objectPath) ? ` | ${ageDecryptStage}` : ""}`,
	};
};

const runScript = (
	target: VerifyTarget,
	file: LatestBackup,
	script: string,
	key: string | null,
	serverId: string | null = target.serverId,
) => {
	if (!key) return runBashScript({ serverId, script });
	const { remote, flags } = fetchCommand(target.destination, file.path);
	return runSealedScript({
		serverId,
		script,
		key,
		head: headCommand(flags, remote),
	});
};

/** Reads `PREFIX:value` lines a verify script prints. */
export const readMarkers = (stdout: string) => {
	const markers = new Map<string, string>();
	for (const line of stdout.split("\n")) {
		const match = /^(VERIFY_[A-Z_]+):(.*)$/.exec(line.trim());
		if (match?.[1]) markers.set(match[1], (match[2] ?? "").trim());
	}
	return markers;
};

const formatSize = (kb: number) => {
	if (kb < 1024) return `${kb} KB`;
	if (kb < 1024 * 1024) return `${(kb / 1024).toFixed(1)} MB`;
	return `${(kb / 1024 / 1024).toFixed(2)} GB`;
};

const plural = (count: number, word: string) =>
	`${count.toLocaleString("en-US")} ${word}${count === 1 ? "" : "s"}`;

/** Runs inside a throwaway alpine container with the scratch volume at /data. */
export const VOLUME_CHECK_SCRIPT = `FILES=$(find /data -type f | wc -l)
KB=$(du -sk /data | cut -f1)
echo "VERIFY_FILES:$FILES"
echo "VERIFY_KB:$KB"
find /data -type f \\( -name '*.db' -o -name '*.sqlite' -o -name '*.sqlite3' \\) > /tmp/dbs
CHECKED=0
BAD=""
HAVE=0
while IFS= read -r f; do
	[ "$(head -c 15 "$f" 2>/dev/null)" = "SQLite format 3" ] || continue
	if [ "$HAVE" = 0 ]; then
		command -v sqlite3 >/dev/null 2>&1 || timeout 120 apk add --no-cache sqlite >/dev/null 2>&1 || { echo "VERIFY_ERROR:could not install sqlite3 to check the SQLite files"; exit 0; }
		HAVE=1
	fi
	CHECKED=$((CHECKED + 1))
	R=$(sqlite3 "$f" "PRAGMA integrity_check;" 2>&1 | head -n 1)
	[ "$R" = "ok" ] || BAD="$BAD \${f#/data/}"
done < /tmp/dbs
echo "VERIFY_SQLITE:$CHECKED"
[ -z "$BAD" ] || echo "VERIFY_SQLITE_BAD:$BAD"
`;

/**
 * Restores a volume archive into a new volume that nothing else uses, looks
 * at what landed, and removes it again whatever happens. The working folder
 * sits under the volume-backups path because Docker mounts it from the host.
 */
export const buildVolumeVerifyScript = ({
	stream,
	workRoot,
	volume,
}: {
	stream: string;
	workRoot: string;
	volume: string;
}) =>
	[
		"set -eo pipefail",
		`mkdir -p ${quote([workRoot])}`,
		`DIR=$(mktemp -d ${quote([`${workRoot}/verify-XXXXXX`])})`,
		`VOL=${quote([volume])}`,
		'cleanup() { docker volume rm -f "$VOL" >/dev/null 2>&1 || true; rm -rf "$DIR"; }',
		"trap cleanup EXIT",
		`${stream} > "$DIR/backup.tar"`,
		`cat > "$DIR/check.sh" <<'DOKPLOY_VERIFY'\n${VOLUME_CHECK_SCRIPT}DOKPLOY_VERIFY`,
		'docker volume create "$VOL" >/dev/null',
		'docker run --rm -v "$VOL:/data" -v "$DIR:/backup:ro" ubuntu tar -C /data -xf /backup/backup.tar',
		'rm -f "$DIR/backup.tar"',
		'docker run --rm -v "$VOL:/data" -v "$DIR:/work:ro" alpine:3.21 sh /work/check.sh',
	].join("\n");

export const parseVolumeVerify = (stdout: string) => {
	const markers = readMarkers(stdout);
	const error = markers.get("VERIFY_ERROR");
	if (error) return { passed: false, detail: `Restored, but ${error}.` };
	const files = Number(markers.get("VERIFY_FILES") ?? Number.NaN);
	const kb = Number(markers.get("VERIFY_KB") ?? 0);
	if (!Number.isFinite(files)) {
		return {
			passed: false,
			detail:
				"The restore ran but reported nothing; treat this backup as unproven.",
		};
	}
	if (files === 0) {
		return {
			passed: false,
			detail: "The archive restored without error but held no files.",
		};
	}
	const bad = markers.get("VERIFY_SQLITE_BAD");
	if (bad) {
		return {
			passed: false,
			detail: `SQLite integrity_check failed for: ${bad.split(" ").filter(Boolean).join(", ")}.`,
		};
	}
	const sqlite = Number(markers.get("VERIFY_SQLITE") ?? 0);
	return {
		passed: true,
		detail: `Restored ${plural(files, "file")} (${formatSize(kb)}) into a scratch volume${sqlite ? `; ${plural(sqlite, "SQLite database")} passed integrity_check` : ""}.`,
	};
};

/** Unpacks Dokploy's own backup in a temp folder and checks what a restore needs. */
export const buildWebServerVerifyScript = (stream: string) =>
	[
		"set -eo pipefail",
		"DIR=$(mktemp -d /tmp/dokploy-verify-XXXXXX)",
		`trap 'rm -rf "$DIR"' EXIT`,
		`${stream} > "$DIR/backup.zip"`,
		'unzip -tqq "$DIR/backup.zip" >/dev/null 2>&1 || { echo "VERIFY_ERROR:the zip archive is damaged"; exit 0; }',
		'mkdir "$DIR/x"',
		'unzip -qq "$DIR/backup.zip" -d "$DIR/x"',
		'rm -f "$DIR/backup.zip"',
		'[ -f "$DIR/x/database.sql" ] || { echo "VERIFY_ERROR:database.sql is missing"; exit 0; }',
		'[ "$(head -c 5 "$DIR/x/database.sql")" = "PGDMP" ] || { echo "VERIFY_ERROR:database.sql is not a PostgreSQL dump"; exit 0; }',
		'[ -d "$DIR/x/filesystem" ] || { echo "VERIFY_ERROR:the filesystem folder is missing"; exit 0; }',
		'echo "VERIFY_FILES:$(find "$DIR/x/filesystem" -type f | wc -l)"',
		'echo "VERIFY_DB_BYTES:$(wc -c < "$DIR/x/database.sql")"',
		'if [ -f "$DIR/x/backup-manifest.json" ]; then echo "VERIFY_MANIFEST:1"; fi',
	].join("\n");

export const parseWebServerVerify = (stdout: string) => {
	const markers = readMarkers(stdout);
	const error = markers.get("VERIFY_ERROR");
	if (error) return { passed: false, detail: `Unpacked, but ${error}.` };
	const files = Number(markers.get("VERIFY_FILES") ?? Number.NaN);
	const dbBytes = Number(markers.get("VERIFY_DB_BYTES") ?? 0);
	if (!Number.isFinite(files)) {
		return {
			passed: false,
			detail:
				"The archive unpacked but reported nothing; treat this backup as unproven.",
		};
	}
	return {
		passed: true,
		detail: `Unpacked cleanly: a ${formatSize(Math.round(dbBytes / 1024))} database dump and ${plural(files, "file")}${markers.has("VERIFY_MANIFEST") ? "" : " (older backup without a manifest)"}.`,
	};
};

export const buildTarListScript = (stream: string) =>
	[
		"set -eo pipefail",
		`ENTRIES=$(${stream} | gunzip | tar -tf - | wc -l)`,
		'echo "VERIFY_ENTRIES:$ENTRIES"',
	].join("\n");

const drillCredentials = (backup: BackupSchedule) => {
	const { databaseType, backupType, metadata } = backup;
	const fromService = backupType === "database";
	switch (databaseType) {
		case "postgres":
			return {
				databaseUser:
					(fromService
						? backup.postgres?.databaseUser
						: metadata?.postgres?.databaseUser) ?? "",
				databasePassword: fromService
					? (backup.postgres?.databasePassword ?? "")
					: "",
			};
		case "mysql":
			return {
				databaseUser: "root",
				databasePassword:
					(fromService
						? backup.mysql?.databaseRootPassword
						: metadata?.mysql?.databaseRootPassword) ?? "",
			};
		case "mariadb":
			return {
				databaseUser:
					(fromService
						? backup.mariadb?.databaseUser
						: metadata?.mariadb?.databaseUser) ?? "",
				databasePassword:
					(fromService
						? backup.mariadb?.databasePassword
						: metadata?.mariadb?.databasePassword) ?? "",
			};
		case "mongo":
			return {
				databaseUser:
					(fromService
						? backup.mongo?.databaseUser
						: metadata?.mongo?.databaseUser) ?? "",
				databasePassword:
					(fromService
						? backup.mongo?.databasePassword
						: metadata?.mongo?.databasePassword) ?? "",
			};
		default:
			return null;
	}
};

const containerSearch = (backup: BackupSchedule) => {
	if (backup.backupType === "compose" && backup.compose) {
		return getComposeContainerCommand(
			backup.compose.appName,
			backup.serviceName ?? "",
			backup.compose.composeType,
		);
	}
	const appName =
		backup.postgres?.appName ||
		backup.mysql?.appName ||
		backup.mariadb?.appName ||
		backup.mongo?.appName ||
		backup.libsql?.appName ||
		"";
	return getServiceContainerCommand(appName);
};

const verifyBackupFile = async (
	target: Extract<VerifyTarget, { kind: "backup" }>,
	file: LatestBackup,
	key: string | null,
): Promise<{ passed: boolean; detail: string }> => {
	const { backup, destination } = target;
	const type = backup.databaseType;
	if (
		type === "postgres" ||
		type === "mysql" ||
		type === "mariadb" ||
		type === "mongo"
	) {
		const credentials = drillCredentials(backup);
		const result = await runRestoreDrill({
			type,
			appName: "",
			databaseUser: credentials?.databaseUser ?? "",
			databasePassword: credentials?.databasePassword ?? "",
			backupFile: file.path,
			destination,
			serverId: target.serverId,
			containerSearchCommand: containerSearch(backup),
			sourceDatabase: backup.database,
			decryptionKey: key,
		});
		return { passed: result.passed, detail: result.detail };
	}
	const { stream } = fetchCommand(destination, file.path);
	if (type === "libsql") {
		const { stdout } = await runScript(
			target,
			file,
			buildTarListScript(stream),
			key,
		);
		const entries = Number(readMarkers(stdout).get("VERIFY_ENTRIES") ?? 0);
		return entries > 0
			? {
					passed: true,
					detail: `The archive opened and lists ${plural(entries, "entry")}.`,
				}
			: { passed: false, detail: "The archive opened but holds nothing." };
	}
	// Dokploy's own backup is made and restored inside the Dokploy container.
	const { stdout } = await runScript(
		target,
		file,
		buildWebServerVerifyScript(stream),
		key,
		null,
	);
	return parseWebServerVerify(stdout);
};

const verifyVolumeFile = async (
	target: Extract<VerifyTarget, { kind: "volume" }>,
	file: LatestBackup,
	key: string | null,
) => {
	const { stream } = fetchCommand(target.destination, file.path);
	const { VOLUME_BACKUPS_PATH } = paths(!!target.serverId);
	const script = buildVolumeVerifyScript({
		stream,
		workRoot: path.join(VOLUME_BACKUPS_PATH, ".verify"),
		volume: `dokploy-verify-${nanoid(12)
			.toLowerCase()
			.replace(/[^a-z0-9]/g, "")}`,
	});
	const { stdout } = await runScript(target, file, script, key);
	return parseVolumeVerify(stdout);
};

const KEEP_RESULTS = 20;

export const recordVerification = async (
	target: { backupId?: string | null; volumeBackupId?: string | null },
	kind: "verify" | "check",
	outcome: VerifyOutcome,
) => {
	await db.insert(abhashBackupVerification).values({
		backupId: target.backupId ?? null,
		volumeBackupId: target.volumeBackupId ?? null,
		kind,
		file: outcome.file,
		passed: outcome.passed,
		detail: outcome.detail,
		durationMs: Math.round(outcome.durationMs),
	});
	const owner = target.backupId
		? eq(abhashBackupVerification.backupId, target.backupId)
		: eq(abhashBackupVerification.volumeBackupId, target.volumeBackupId ?? "");
	const old = await db
		.select({ id: abhashBackupVerification.id })
		.from(abhashBackupVerification)
		.where(and(owner, eq(abhashBackupVerification.kind, kind)))
		.orderBy(desc(abhashBackupVerification.checkedAt))
		.offset(KEEP_RESULTS);
	if (old.length) {
		await db.delete(abhashBackupVerification).where(
			inArray(
				abhashBackupVerification.id,
				old.map((row) => row.id),
			),
		);
	}
};

export const targetIds = (target: VerifyTarget) =>
	target.kind === "backup"
		? { backupId: target.backup.backupId }
		: { volumeBackupId: target.volumeBackup.volumeBackupId };

/**
 * Restores the newest backup into a scratch target that never touches live
 * data and records the result. A sealed backup needs its key, which is used
 * for this run only; a missing or wrong key is thrown, not recorded.
 */
export const verifyLatestBackup = async (
	target: VerifyTarget,
	decryptionKey?: string | null,
): Promise<VerifyOutcome> => {
	const startedAt = Date.now();
	const file = await latestBackupFile(target);
	if (!file) {
		const outcome = {
			passed: false,
			detail: "No backup file was found in the destination.",
			file: null,
			durationMs: Date.now() - startedAt,
		};
		await recordVerification(targetIds(target), "verify", outcome);
		return outcome;
	}
	const key = isSealedBackup(file.name)
		? requireBackupKey(decryptionKey)
		: null;
	let result: { passed: boolean; detail: string };
	try {
		result =
			target.kind === "backup"
				? await verifyBackupFile(target, file, key)
				: await verifyVolumeFile(target, file, key);
	} catch (error) {
		if (error instanceof WrongBackupKey || error instanceof BackupKeyRequired) {
			throw error;
		}
		result = { passed: false, detail: lastLine(error) };
	}
	const outcome = {
		...result,
		detail: redactRcloneCredentials(result.detail),
		file: file.name,
		durationMs: Date.now() - startedAt,
	};
	await recordVerification(targetIds(target), "verify", outcome);
	return outcome;
};

export const lastVerifications = async (target: {
	backupId?: string;
	volumeBackupId?: string;
}) => {
	const owner = target.backupId
		? eq(abhashBackupVerification.backupId, target.backupId)
		: eq(abhashBackupVerification.volumeBackupId, target.volumeBackupId ?? "");
	const [verify] = await db
		.select()
		.from(abhashBackupVerification)
		.where(and(owner, eq(abhashBackupVerification.kind, "verify")))
		.orderBy(desc(abhashBackupVerification.checkedAt))
		.limit(1);
	const [check] = await db
		.select()
		.from(abhashBackupVerification)
		.where(and(owner, eq(abhashBackupVerification.kind, "check")))
		.orderBy(desc(abhashBackupVerification.checkedAt))
		.limit(1);
	return { verify: verify ?? null, check: check ?? null };
};
