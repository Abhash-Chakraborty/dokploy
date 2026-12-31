import type { apiRestoreBackup } from "@dokploy/server/db/schema";
import {
	headCommand,
	isSealedBackup,
	requireBackupKey,
} from "@dokploy/server/services/abhash/backup-crypt/age";
import { runSealedScript } from "@dokploy/server/services/abhash/backup-crypt/run";
import type { Destination } from "@dokploy/server/services/destination";
import type { Mongo } from "@dokploy/server/services/mongo";
import { quote } from "shell-quote";
import type { z } from "zod";
import {
	getDownloadRemote,
	getRcloneFlags,
	getS3CredentialsOptions,
} from "../backups/utils";
import { execAsync, execAsyncRemote } from "../process/execAsync";
import { getRestoreCommand } from "./utils";

export const restoreMongoBackup = async (
	mongo: Mongo,
	destination: Destination,
	backupInput: z.infer<typeof apiRestoreBackup>,
	emit: (log: string) => void,
) => {
	try {
		const { appName, databasePassword, databaseUser, serverId } = mongo;
		const sealed = isSealedBackup(backupInput.backupFile);
		const key = sealed ? requireBackupKey(backupInput.decryptionKey) : null;

		const backupPath = getDownloadRemote(destination, backupInput.backupFile);
		const rcloneFlags = getRcloneFlags(
			destination,
			backupPath,
			await getS3CredentialsOptions(serverId),
		);
		const rcloneCommand = `rclone copy ${rcloneFlags.join(" ")} ${quote([backupPath])}`;

		const command = getRestoreCommand({
			appName,
			type: "mongo",
			credentials: {
				database: backupInput.databaseName,
				databaseUser,
				databasePassword,
			},
			restoreType: "database",
			rcloneCommand,
			backupFile: backupInput.backupFile.replace(/\.bin$/, ""),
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
			await execAsync(command);
		}

		emit("Restore completed successfully!");
	} catch (error) {
		console.error(error);
		emit(
			`Error: ${
				error instanceof Error ? error.message : "Error restoring mongo backup"
			}`,
		);
		throw new Error(
			error instanceof Error ? error.message : "Error restoring mongo backup",
		);
	}
};
