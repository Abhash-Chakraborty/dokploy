import type { apiRestoreBackup } from "@dokploy/server/db/schema";
import {
	ageDecryptStage,
	headCommand,
	isSealedBackup,
	requireBackupKey,
} from "@dokploy/server/services/abhash/backup-crypt/age";
import { runSealedScript } from "@dokploy/server/services/abhash/backup-crypt/run";
import type { Destination } from "@dokploy/server/services/destination";
import type { MySql } from "@dokploy/server/services/mysql";
import { quote } from "shell-quote";
import type { z } from "zod";
import {
	getDownloadRemote,
	getRcloneFlags,
	getS3CredentialsOptions,
} from "../backups/utils";
import { execAsync, execAsyncRemote } from "../process/execAsync";
import { getRestoreCommand } from "./utils";

export const restoreMySqlBackup = async (
	mysql: MySql,
	destination: Destination,
	backupInput: z.infer<typeof apiRestoreBackup>,
	emit: (log: string) => void,
) => {
	try {
		const { appName, databaseRootPassword, serverId } = mysql;
		const sealed = isSealedBackup(backupInput.backupFile);
		const key = sealed ? requireBackupKey(backupInput.decryptionKey) : null;

		const backupPath = getDownloadRemote(destination, backupInput.backupFile);
		const rcloneFlags = getRcloneFlags(
			destination,
			backupPath,
			await getS3CredentialsOptions(serverId),
		);

		const rcloneCommand = `rclone cat ${rcloneFlags.join(" ")} ${quote([backupPath])}${sealed ? ` | ${ageDecryptStage}` : ""} | gunzip`;

		const command = getRestoreCommand({
			appName,
			type: "mysql",
			credentials: {
				database: backupInput.databaseName,
				databasePassword: databaseRootPassword,
			},
			restoreType: "database",
			rcloneCommand,
		});

		emit("Starting restore...");
		emit(
			`Restoring database: ${backupInput.databaseName} from ${backupInput.backupFile}`,
		);

		if (key) {
			await runSealedScript({
				serverId,
				script: command,
				key,
				head: headCommand(rcloneFlags, backupPath),
			});
		} else if (serverId) {
			await execAsyncRemote(serverId, command);
		} else {
			await execAsync(command, { shell: "/bin/bash" });
		}

		emit("Restore completed successfully!");
	} catch (error) {
		console.error(error);
		emit(
			`Error: ${
				error instanceof Error ? error.message : "Error restoring mysql backup"
			}`,
		);
		throw new Error(
			error instanceof Error ? error.message : "Error restoring mysql backup",
		);
	}
};
