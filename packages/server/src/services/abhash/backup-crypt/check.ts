import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { backups, volumeBackups } from "../../../db/schema";
import { getS3Credentials } from "../../../utils/backups/utils";
import { sendDatabaseBackupNotifications } from "../../../utils/notifications/database-backup";
import { sendDokployBackupNotifications } from "../../../utils/notifications/dokploy-backup";
import { sendVolumeBackupNotifications } from "../../../utils/notifications/volume-backup";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { findEnvironmentById } from "../../environment";
import { findProjectById } from "../../project";
import { AGE_HEADER, headCommand, isSealedBackup } from "./age";
import { backupDeadline } from "./cron";
import {
	backupTarget,
	type LatestBackup,
	latestBackupFile,
	recordVerification,
	targetIds,
	type VerifyTarget,
	volumeTarget,
} from "./verify";

export type CheckFinding = { passed: boolean; detail: string };

/**
 * The checks that need no key: the newest backup exists, is recent enough for
 * its schedule, is not empty and, when sealed, starts like an age file.
 */
export const judgeLatestBackup = ({
	file,
	schedule,
	now,
	header,
}: {
	file: LatestBackup | null;
	schedule: string;
	now: Date;
	header?: string | null;
}): CheckFinding => {
	if (!file) {
		return {
			passed: false,
			detail: "No backup file was found in the destination.",
		};
	}
	if (file.size <= 0) {
		return {
			passed: false,
			detail: `The newest backup, ${file.name}, is empty.`,
		};
	}
	let deadline: Date | null = null;
	try {
		deadline = backupDeadline(schedule, now);
	} catch {
		deadline = null;
	}
	const modified = new Date(file.modifiedAt);
	if (deadline && !Number.isNaN(modified.getTime()) && modified < deadline) {
		return {
			passed: false,
			detail: `The newest backup is from ${modified.toISOString().slice(0, 16).replace("T", " ")} UTC, but the schedule (${schedule}) should have made one since ${deadline.toISOString().slice(0, 16).replace("T", " ")} UTC.`,
		};
	}
	if (isSealedBackup(file.name) && header !== AGE_HEADER) {
		return {
			passed: false,
			detail: `${file.name} doesn't start with the age header, so it can't be opened with the key.`,
		};
	}
	return {
		passed: true,
		detail: `${file.name} is recent, ${file.size.toLocaleString("en-US")} bytes${isSealedBackup(file.name) ? " and a valid age file" : ""}.`,
	};
};

const readHeader = async (target: VerifyTarget, file: LatestBackup) => {
	const { destination } = target;
	const remote = `:s3:${destination.bucket}/${file.path}`;
	const command = headCommand(
		getS3Credentials(destination),
		remote,
		AGE_HEADER.length,
	);
	try {
		const { stdout } = target.serverId
			? await execAsyncRemote(target.serverId, command)
			: await execAsync(command);
		return stdout;
	} catch {
		return null;
	}
};

const notifyFailure = async (target: VerifyTarget, detail: string) => {
	const message = `Monthly backup check failed: ${detail}`;
	if (target.kind === "volume") {
		const vb = target.volumeBackup;
		const project = (vb.application ?? vb.compose)?.environment?.project;
		await sendVolumeBackupNotifications({
			projectName: project?.name ?? "Unknown Project",
			applicationName: vb.name,
			volumeName: vb.volumeName,
			serviceType: vb.serviceType === "mongo" ? "mongodb" : vb.serviceType,
			type: "error",
			organizationId: project?.organizationId ?? "",
			projectId: project?.projectId ?? null,
			errorMessage: message,
		});
		return;
	}
	const { backup } = target;
	if (backup.databaseType === "web-server") {
		await sendDokployBackupNotifications({
			type: "error",
			errorMessage: message,
		});
		return;
	}
	const service =
		backup.compose ??
		backup.postgres ??
		backup.mysql ??
		backup.mariadb ??
		backup.mongo ??
		backup.libsql;
	if (!service) return;
	const environment = await findEnvironmentById(service.environmentId);
	const project = await findProjectById(environment.projectId);
	await sendDatabaseBackupNotifications({
		applicationName: service.name,
		projectName: project.name,
		databaseType:
			backup.databaseType === "mongo" ? "mongodb" : backup.databaseType,
		type: "error",
		organizationId: project.organizationId,
		projectId: project.projectId,
		errorMessage: message,
		databaseName: backup.database,
	});
};

const checkTarget = async (target: VerifyTarget, schedule: string) => {
	const startedAt = Date.now();
	let finding: CheckFinding;
	let file: LatestBackup | null = null;
	try {
		file = await latestBackupFile(target);
		const header =
			file && isSealedBackup(file.name) && file.size > 0
				? await readHeader(target, file)
				: null;
		finding = judgeLatestBackup({ file, schedule, now: new Date(), header });
	} catch (error) {
		finding = {
			passed: false,
			detail: error instanceof Error ? error.message : String(error),
		};
	}
	await recordVerification(targetIds(target), "check", {
		...finding,
		file: file?.name ?? null,
		durationMs: Date.now() - startedAt,
	});
	if (!finding.passed) {
		await notifyFailure(target, finding.detail).catch((error) =>
			console.error("[backup-check] Could not send the alert", error),
		);
	}
	return finding;
};

/** Checks every enabled backup; returns how many failed. */
export const runMonthlyBackupCheck = async (
	log: (line: string) => unknown = () => {},
) => {
	let failed = 0;
	let checked = 0;
	const databaseJobs = await db.query.backups.findMany({
		where: eq(backups.enabled, true),
		columns: { backupId: true, schedule: true },
	});
	for (const job of databaseJobs) {
		const target = await backupTarget(job.backupId).catch(() => null);
		if (!target) continue;
		const finding = await checkTarget(target, job.schedule);
		checked++;
		if (!finding.passed) failed++;
		await log(
			`${finding.passed ? "ok" : "FAILED"} backup ${job.backupId}: ${finding.detail}`,
		);
	}
	const volumeJobs = await db.query.volumeBackups.findMany({
		where: eq(volumeBackups.enabled, true),
		columns: { volumeBackupId: true, cronExpression: true },
	});
	for (const job of volumeJobs) {
		const target = await volumeTarget(job.volumeBackupId).catch(() => null);
		if (!target) continue;
		const finding = await checkTarget(target, job.cronExpression);
		checked++;
		if (!finding.passed) failed++;
		await log(
			`${finding.passed ? "ok" : "FAILED"} volume backup ${job.volumeBackupId}: ${finding.detail}`,
		);
	}
	return { checked, failed };
};
