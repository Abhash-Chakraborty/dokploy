import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { abhashMeshProvider } from "../../../db/schema";
import { sendFactsNotification } from "../notify";
import { openSecretPullRequest } from "../secrets/repo-scan";
import {
	type ChangedFile,
	providerById,
	pushFiles,
	readRepoFile,
} from "../security/github";
import type { PushPayload } from "../security/service";
import { applyPolicy, readPolicyDocument } from "./policy";
import type { ProviderRow } from "./service";

const repoName = (row: ProviderRow) =>
	row.policyRepo ? `${row.policyRepo.owner}/${row.policyRepo.repo}` : "";

/**
 * A push that changes the linked policy file applies it to the network.
 * A file that fails validation leaves the network alone and notifies.
 */
export const handleMeshPolicyPush = async (
	githubId: string,
	payload: PushPayload,
) => {
	const repo = payload.repository?.full_name;
	const after = payload.after;
	if (!repo || !after || payload.deleted || /^0+$/.test(after)) return [];
	const rows = (await db.query.abhashMeshProvider.findMany()).filter(
		(row) =>
			row.active &&
			row.policyRepo?.githubId === githubId &&
			repoName(row).toLowerCase() === repo.toLowerCase() &&
			payload.ref === `refs/heads/${row.policyRepo.branch}`,
	);
	if (rows.length === 0) return [];
	const github = await providerById(githubId);
	if (!github) return [];
	let files: ChangedFile[] | null = null;
	const results: { providerId: string; applied: boolean; error?: string }[] =
		[];
	for (const row of rows) {
		const link = row.policyRepo;
		if (!link) continue;
		files ??= await pushFiles(github, repo, payload.before ?? null, after);
		const changed = files.some(
			(file) => file.filename === link.path && file.status !== "removed",
		);
		if (!changed) continue;
		const content = await readRepoFile(github, repo, link.path, after);
		if (content === null) continue;
		try {
			const current = await readPolicyDocument(row);
			await applyPolicy(row, {
				content,
				version: current.version,
				source: "repo",
				actor: `${repo}@${after.slice(0, 7)}`,
				note: payload.compare ?? null,
			});
			results.push({ providerId: row.id, applied: true });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			results.push({ providerId: row.id, applied: false, error: message });
			await sendFactsNotification(row.organizationId, {
				title: `The network policy in ${repo} was not applied`,
				event: "mesh-policy-rejected",
				facts: [
					{ name: "Network", value: row.name },
					{ name: "File", value: `${link.path} at ${after.slice(0, 7)}` },
					{ name: "Problem", value: message.slice(0, 800) },
				],
			}).catch(() => 0);
		}
	}
	return results;
};

/**
 * Sends a change made outside the repository back to it as a pull request,
 * so the file stays the source of truth. Skipped when the file already
 * matches.
 */
export const openPolicyPullRequest = async (
	row: ProviderRow,
	content: string,
	reason: string,
) => {
	const link = row.policyRepo;
	if (!link?.pullRequests) return null;
	const github = await providerById(link.githubId);
	if (!github?.githubAppId || !github.githubPrivateKey) return null;
	const repo = repoName(row);
	const inRepo = await readRepoFile(github, repo, link.path, link.branch);
	if (inRepo !== null && inRepo.trim() === content.trim()) return null;
	const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
	return openSecretPullRequest(github, {
		owner: link.owner,
		repo: link.repo,
		base: link.branch,
		branch: `dokploy/network-policy-${stamp}`,
		title: `Update ${link.path} from ${row.name}`,
		body: `${reason}\n\nDokploy opened this so ${link.path} matches what the network runs now. Merging it applies nothing new.`,
		message: `Update ${link.path} from ${row.name}`,
		files: [{ path: link.path, content }],
	});
};

export const setPolicyRepo = async (
	providerId: string,
	link: ProviderRow["policyRepo"],
) => {
	await db
		.update(abhashMeshProvider)
		.set({ policyRepo: link ?? null })
		.where(eq(abhashMeshProvider.id, providerId));
};
