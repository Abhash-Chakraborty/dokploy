import { CLEANUP_CRON_JOB, IS_CLOUD } from "@dokploy/server/constants";
import { member } from "@dokploy/server/db/schema";
import {
	getJobRetention,
	parseRcloneTimed,
	selectGfsKeep,
} from "@dokploy/server/services/abhash/backups/retention";
import {
	recordScheduledCleanup,
	startDiskPressureWatch,
} from "@dokploy/server/services/abhash/cleanup/runs";
import type { BackupSchedule } from "@dokploy/server/services/backup";
import { findDestinationById } from "@dokploy/server/services/destination";
import { getAllServers } from "@dokploy/server/services/server";
import { getWebServerSettings } from "@dokploy/server/services/web-server-settings";
import { eq } from "drizzle-orm";
import { scheduleJob } from "node-schedule";
import { quote } from "shell-quote";
import { db } from "../../db/index";
import { startLogCleanup } from "../access-log/handler";
import { cleanupAll } from "../docker/utils";
import { sendDockerCleanupNotifications } from "../notifications/docker-cleanup";
import { execAsync, execAsyncRemote } from "../process/execAsync";
import { redactRcloneCredentials } from "./redact";
import {
	getBackupFilesInclude,
	getBackupFolder,
	getS3Credentials,
	getS3CredentialsOptions,
	scheduleBackup,
} from "./utils";

export const initCronJobs = async () => {
	console.log("Setting up cron jobs....");

	const webServerSettings = await getWebServerSettings();

	if (webServerSettings?.enableDockerCleanup) {
		try {
			scheduleJob("docker-cleanup", CLEANUP_CRON_JOB, async () => {
				console.log(
					`Docker Cleanup ${new Date().toLocaleString()}]  Running docker cleanup`,
				);

				await recordScheduledCleanup(null, null, () => cleanupAll());

				const owner = await db.query.member.findFirst({
					where: eq(member.role, "owner"),
				});
				if (owner) {
					await sendDockerCleanupNotifications(owner.organizationId);
				}
			});
		} catch (error) {
			console.error("[Backup] Docker Cleanup Error", error);
		}
	}

	startDiskPressureWatch();

	const servers = await getAllServers();

	for (const server of servers) {
		const { serverId, enableDockerCleanup, name, organizationId } = server;
		if (enableDockerCleanup) {
			try {
				scheduleJob(serverId, CLEANUP_CRON_JOB, async () => {
					console.log(
						`SERVER-BACKUP[${new Date().toLocaleString()}] Running Cleanup ${name}`,
					);

					await recordScheduledCleanup(serverId, organizationId, () =>
						cleanupAll(serverId),
					);

					await sendDockerCleanupNotifications(
						organizationId,
						`Docker cleanup for Server ${name} (${serverId})`,
					);
				});
			} catch (error) {
				console.error(`[Backup] ${error}`);
			}
		}
	}

	const backups = await db.query.backups.findMany({
		with: {
			destination: true,
			postgres: true,
			mariadb: true,
			mysql: true,
			mongo: true,
			libsql: true,
			user: true,
			compose: true,
		},
	});

	for (const backup of backups) {
		try {
			if (backup.enabled) {
				scheduleBackup(backup);
				console.log(
					`[Backup] ${backup.databaseType} Enabled with cron: [${backup.schedule}]`,
				);
			}
		} catch (error) {
			console.error(`[Backup] ${backup.databaseType} Error`, error);
		}
	}

	if (webServerSettings?.logCleanupCron) {
		try {
			console.log(
				"Starting log requests cleanup",
				webServerSettings.logCleanupCron,
			);
			await startLogCleanup(webServerSettings.logCleanupCron);
		} catch (error) {
			console.error("[Backup] Log Cleanup Error", error);
		}
	}
};

// Files that sit beside a backup and only make sense with it: its checksum,
// and the sealed recovery keys (".keys.age") for web-server backups.
const COMPANIONS = [".sha256", ".keys.age"];
const companionOf = (name: string) =>
	COMPANIONS.find((suffix) => name.endsWith(suffix));

// A bundle is named after the backup without its encryption suffix
// ("x.zip.keys.age" for "x.zip.age" or "x.zip.bin"), a checksum after the
// stored object ("x.zip.age.sha256").
export const companionKept = (companion: string, kept: Set<string>) => {
	const suffix = companionOf(companion);
	if (!suffix) return true;
	const base = companion.slice(0, -suffix.length);
	if (kept.has(base)) return true;
	return (
		suffix === ".keys.age" &&
		(kept.has(`${base}.age`) || kept.has(`${base}.bin`))
	);
};

export const keepLatestNBackups = async (
	backup: BackupSchedule,
	serverId?: string | null,
) => {
	// 0 also immediately returns which is good as the empty "keep latest" field in the UI
	// is saved as 0 in the database
	const tiers = await getJobRetention(backup.backupId).catch(() => null);
	if (!backup.keepLatestCount && !tiers) return;
	if (IS_CLOUD && !serverId) return;

	try {
		const destination = await findDestinationById(backup.destinationId);
		const rcloneFlags = getS3Credentials(
			destination,
			await getS3CredentialsOptions(serverId),
		);
		const backupFilesPath = `:s3:${destination.bucket}/${getBackupFolder(backup)}`;

		const run = (command: string) =>
			serverId ? execAsyncRemote(serverId, command) : execAsync(command);
		// --files-only --include: only this backup's own files are touched by rclone.
		// Web-server backups also write a .sha256 and sealed keys beside each archive.
		const includes = [getBackupFilesInclude(backup)];
		if (backup.databaseType === "web-server")
			includes.push("*.zip.sha256", "*.zip.age.sha256", "*.zip.keys.age");
		// sort by server mtime: custom names break lexical order
		const { stdout } = await run(
			`rclone lsf ${rcloneFlags.join(" ")} --files-only ${includes.map((include) => `--include ${quote([include])}`).join(" ")} --format "tp" --use-server-modtime ${quote([backupFilesPath])}`,
		);
		const files = stdout
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean)
			.map((line) => {
				const separator = line.indexOf(";");
				return {
					modTime: line.slice(0, separator),
					name: line.slice(separator + 1),
				};
			});
		const backups = files
			.filter((file) => !companionOf(file.name))
			.sort((a, b) => b.modTime.localeCompare(a.modTime))
			.map((file) => file.name);
		const kept = tiers
			? selectGfsKeep(
					parseRcloneTimed(stdout).filter((file) => !companionOf(file.name)),
					tiers,
				)
			: new Set(backups.slice(0, backup.keepLatestCount ?? 0));
		// Companions go with their backup; ones whose backup is gone are cleared too.
		const orphanChecksums = files
			.map((file) => file.name)
			.filter((name) => companionOf(name) && !companionKept(name, kept));
		for (const name of [
			...backups.filter((name) => !kept.has(name)),
			...orphanChecksums,
		]) {
			await run(
				`rclone deletefile ${rcloneFlags.join(" ")} ${quote([`${backupFilesPath}${name}`])}`,
			);
		}
	} catch (error) {
		console.error(redactRcloneCredentials(String(error)));
	}
};
