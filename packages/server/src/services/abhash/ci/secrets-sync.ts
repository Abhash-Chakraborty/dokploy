import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../../db";
import { abhashSecret, github } from "../../../db/schema";
import { putRepoActionsSecret, repoActionsPublicKey } from "../github/hub";
import { readSecretValue } from "../vault/secrets";
import { encryptForGithub } from "./sealed-box";
import { getCiRepo, updateCiRepo } from "./settings";

export type SecretSyncResult = {
	synced: string[];
	failed: { name: string; error: string }[];
	at: string;
};

/**
 * Copies the chosen Vault secrets into a repository's Actions secrets. GitHub
 * only accepts values sealed to the repository's public key, so plaintext
 * never leaves this server.
 */
export const syncRepoSecrets = async (
	organizationId: string,
	repo: string,
	updatedBy?: string,
): Promise<SecretSyncResult> => {
	const settings = await getCiRepo(organizationId, repo);
	const at = new Date().toISOString();
	const finish = async (result: Omit<SecretSyncResult, "at">) => {
		const error =
			result.failed.length > 0
				? result.failed.map((f) => `${f.name}: ${f.error}`).join("; ")
				: null;
		await updateCiRepo(
			organizationId,
			repo,
			(current) => ({
				...current,
				lastSyncAt: at,
				lastSyncError: error?.slice(0, 500) ?? null,
			}),
			updatedBy,
		);
		return { ...result, at };
	};

	if (!settings.githubId)
		return finish({
			synced: [],
			failed: [
				{ name: "*", error: "No GitHub connection is set for this repository" },
			],
		});
	const provider = await db.query.github.findFirst({
		where: eq(github.githubId, settings.githubId),
		with: { gitProvider: true },
	});
	if (!provider || provider.gitProvider.organizationId !== organizationId)
		return finish({
			synced: [],
			failed: [{ name: "*", error: "The GitHub connection is gone" }],
		});
	if (settings.secrets.length === 0) return finish({ synced: [], failed: [] });

	const [owner = "", name = ""] = settings.repo.split("/");
	let key: { keyId: string; key: string };
	try {
		key = await repoActionsPublicKey(provider, owner, name);
	} catch (error) {
		return finish({
			synced: [],
			failed: [
				{
					name: "*",
					error: `GitHub refused the public key request: ${error instanceof Error ? error.message : String(error)}. Approve the Secrets permission for the app.`,
				},
			],
		});
	}

	const rows = await db.query.abhashSecret.findMany({
		where: and(
			eq(abhashSecret.organizationId, organizationId),
			inArray(
				abhashSecret.id,
				settings.secrets.map((s) => s.secretId),
			),
		),
	});
	const synced: string[] = [];
	const failed: SecretSyncResult["failed"] = [];
	for (const mapping of settings.secrets) {
		const row = rows.find((r) => r.id === mapping.secretId);
		if (!row) {
			failed.push({
				name: mapping.name,
				error: "The Vault secret was deleted",
			});
			continue;
		}
		try {
			const value = await readSecretValue(row);
			await putRepoActionsSecret(provider, owner, name, {
				name: mapping.name,
				encryptedValue: encryptForGithub(value, key.key),
				keyId: key.keyId,
			});
			synced.push(mapping.name);
		} catch (error) {
			failed.push({
				name: mapping.name,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
	return finish({ synced, failed });
};
