import { nanoid } from "nanoid";
import { quote } from "shell-quote";
import {
	ageDecryptStage,
	BackupKeyRequired,
	headCommand,
	isSealedBackup,
	requireBackupKey,
	WrongBackupKey,
} from "../../services/abhash/backup-crypt/age";
import {
	runBashScript,
	runSealedScript,
} from "../../services/abhash/backup-crypt/run";
import type { Destination } from "../../services/destination";
import { redactRcloneCredentials } from "../backups/redact";
import { getDownloadRemote, getRcloneFlags } from "../backups/utils";
import {
	buildDrillCommands,
	buildRestoreDrillScript,
	type DrillDatabaseType,
	parseRestoreDrill,
	type RestoreDrillResult,
	scratchDatabaseName,
} from "./drill";
import { getComposeSearchCommand, stripDatabaseSwitchCommand } from "./utils";

export interface RestoreDrillInput {
	type: DrillDatabaseType;
	appName: string;
	databaseUser: string;
	databasePassword: string;
	/** Key of the dump inside the destination bucket. */
	backupFile: string;
	destination: Destination;
	serverId?: string | null;
	/** Finds the database container; defaults to the database service's. */
	containerSearchCommand?: string;
	/** Mongo only: the database the dump was taken from. */
	sourceDatabase?: string;
	/** The age key, for a sealed (.age) dump. */
	decryptionKey?: string | null;
}

/**
 * Restores a real backup into a throwaway database and reports whether it
 * actually worked. Nothing touches the live database.
 */
export const runRestoreDrill = async (
	input: RestoreDrillInput,
): Promise<RestoreDrillResult> => {
	const scratch = scratchDatabaseName(nanoid());
	const startedAt = Date.now();

	const sealed = isSealedBackup(input.backupFile);
	const key = sealed ? requireBackupKey(input.decryptionKey) : null;
	const backupPath = getDownloadRemote(input.destination, input.backupFile);
	const rcloneFlags = getRcloneFlags(input.destination, backupPath);
	// A MariaDB dump names its own database and would switch back to it, so the
	// restore would land in the live database instead of the scratch one.
	const switches = input.type === "mysql" || input.type === "mariadb";
	const rcloneCommand = `rclone cat ${rcloneFlags.join(" ")} ${quote([backupPath])}${sealed ? ` | ${ageDecryptStage}` : ""} | gunzip${switches ? ` | ${stripDatabaseSwitchCommand}` : ""}`;

	const script = buildRestoreDrillScript({
		containerSearchCommand:
			input.containerSearchCommand ??
			getComposeSearchCommand(input.appName, "database"),
		rcloneCommand,
		commands: buildDrillCommands(input.type, scratch, {
			databaseUser: input.databaseUser,
			databasePassword: input.databasePassword,
			sourceDatabase: input.sourceDatabase,
		}),
	});

	try {
		const { stdout } = key
			? await runSealedScript({
					serverId: input.serverId,
					script,
					key,
					head: headCommand(rcloneFlags, backupPath),
				})
			: await runBashScript({ serverId: input.serverId, script });
		return parseRestoreDrill(scratch, stdout, Date.now() - startedAt);
	} catch (error) {
		if (error instanceof WrongBackupKey || error instanceof BackupKeyRequired) {
			throw error;
		}
		const stdout = (error as { stdout?: string } | undefined)?.stdout ?? "";
		if (stdout.includes("DRILL_ERROR:")) {
			return parseRestoreDrill(scratch, stdout, Date.now() - startedAt);
		}
		// A non-zero exit is the interesting case: it means the dump didn't
		// restore. Surface whatever the engine said rather than a generic error.
		const stderr = (error as { stderr?: string } | undefined)?.stderr ?? "";
		const message =
			stderr.trim() ||
			(error instanceof Error ? error.message : "The drill could not run.");
		return {
			passed: false,
			detail: redactRcloneCredentials(
				message.split("\n").slice(-4).join(" ").slice(0, 400),
			),
			tableCount: 0,
			scratchDatabase: scratch,
			durationMs: Date.now() - startedAt,
		};
	}
};
