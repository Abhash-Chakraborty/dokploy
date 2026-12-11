import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { github } from "../../../db/schema";
import { branchHeadSha, postCommitStatus } from "./hub";

export type DeployStatusTarget = {
	sourceType: string;
	githubId: string | null;
	owner: string | null;
	repository: string | null;
	branch: string | null;
	name: string;
};

export type DeployStatus = { finish: (ok: boolean) => void };

const TIMEOUT_MS = 10_000;

const withTimeout = <T>(promise: Promise<T>) =>
	Promise.race([
		promise,
		new Promise<never>((_, reject) =>
			setTimeout(() => reject(new Error("GitHub took too long")), TIMEOUT_MS),
		),
	]);

const warn = (what: string, error: unknown) =>
	console.warn(
		`[commit-status] ${what}: ${error instanceof Error ? error.message : String(error)}`,
	);

/**
 * Marks the commit being deployed as pending on GitHub, and returns a way to
 * mark it done. Runs in the background: a deploy never waits on GitHub, and
 * a failed status call is only logged.
 */
export const startDeployStatus = (
	target: DeployStatusTarget,
	targetUrl: string,
): DeployStatus => {
	const { githubId, owner, repository, branch } = target;
	if (
		target.sourceType !== "github" ||
		!githubId ||
		!owner ||
		!repository ||
		!branch
	)
		return { finish: () => {} };
	const context = `dokploy/${target.name}`;

	const started = (async () => {
		const provider = await db.query.github.findFirst({
			where: eq(github.githubId, githubId),
		});
		if (
			!provider?.githubAppId ||
			!provider.githubPrivateKey ||
			!provider.githubInstallationId
		)
			return null;
		const sha = await withTimeout(
			branchHeadSha(provider, owner, repository, branch),
		);
		await withTimeout(
			postCommitStatus(provider, owner, repository, sha, {
				state: "pending",
				context,
				description: "Deploying",
				targetUrl,
			}),
		);
		return { provider, sha };
	})().catch((error) => {
		warn(`pending status for ${owner}/${repository}`, error);
		return null;
	});

	return {
		finish: (ok) => {
			void started.then(async (ready) => {
				if (!ready) return;
				try {
					await withTimeout(
						postCommitStatus(ready.provider, owner, repository, ready.sha, {
							state: ok ? "success" : "failure",
							context,
							description: ok ? "Deployed" : "Deploy failed",
							targetUrl,
						}),
					);
				} catch (error) {
					warn(`final status for ${owner}/${repository}`, error);
				}
			});
		},
	};
};
