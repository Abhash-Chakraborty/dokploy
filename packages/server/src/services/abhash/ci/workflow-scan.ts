import { db } from "../../../db";
import { haveGithubRequirements } from "../../../utils/providers/github";
import { missingMoveGrants } from "../github/app-grants";
import {
	installationGrants,
	installationRepos,
	readWorkflowFiles,
} from "../github/hub";
import { openSecretPullRequest } from "../secrets/repo-scan";
import { ciLinkableServices } from "./history";
import { listCiJobs } from "./jobs";
import { ciTargets } from "./service";
import { getCiSettings } from "./settings";
import {
	classifyWorkflow,
	type MoveCapabilities,
	rewriteRunsOn,
	summarizePlacements,
	type WorkflowJobPlacement,
} from "./workflow-move";

export type RepoWorkflows = {
	githubId: string;
	repo: string;
	defaultBranch: string;
	htmlUrl: string;
	jobs: WorkflowJobPlacement[];
	summary: ReturnType<typeof summarizePlacements>;
	error: string | null;
};

const CACHE_MS = 10 * 60_000;
const MAX_REPOS = 80;
const cache = new Map<string, { at: number; value: RepoWorkflows }>();

const providersOf = async (organizationId: string) => {
	const rows = await db.query.github.findMany({ with: { gitProvider: true } });
	return rows.filter(
		(p) =>
			p.gitProvider.organizationId === organizationId &&
			haveGithubRequirements(p),
	);
};

/** Whether this organization's CI servers can take Android and macOS jobs. */
export const moveCapabilities = async (
	organizationId: string,
): Promise<MoveCapabilities> => {
	const settings = await getCiSettings(organizationId);
	const targets = await ciTargets(
		organizationId,
		await listCiJobs(organizationId),
		settings.macServers,
	);
	return {
		android: targets.some(
			(t) =>
				settings.servers.includes(t.id) &&
				t.shape?.kvm &&
				t.shape.arch === "x64" &&
				t.shape.os !== "darwin",
		),
		macos: settings.macServers.length > 0,
	};
};

const errorText = (error: unknown) =>
	error instanceof Error ? error.message : "GitHub didn't answer";

const scanRepo = async (
	provider: Awaited<ReturnType<typeof providersOf>>[number],
	repo: {
		owner: string;
		name: string;
		fullName: string;
		defaultBranch: string;
		htmlUrl: string;
	},
	caps: MoveCapabilities,
	fresh: boolean,
): Promise<RepoWorkflows> => {
	const key = `${provider.githubId}|${repo.fullName.toLowerCase()}|${caps.android}|${caps.macos}`;
	const hit = cache.get(key);
	if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
	let value: RepoWorkflows;
	try {
		const files = await readWorkflowFiles(
			provider,
			repo.owner,
			repo.name,
			repo.defaultBranch,
		);
		const jobs = files.flatMap((f) => classifyWorkflow(f.path, f.text, caps));
		value = {
			githubId: provider.githubId,
			repo: repo.fullName,
			defaultBranch: repo.defaultBranch,
			htmlUrl: repo.htmlUrl,
			jobs,
			summary: summarizePlacements(jobs),
			error: null,
		};
	} catch (error) {
		value = {
			githubId: provider.githubId,
			repo: repo.fullName,
			defaultBranch: repo.defaultBranch,
			htmlUrl: repo.htmlUrl,
			jobs: [],
			summary: summarizePlacements([]),
			error: errorText(error),
		};
	}
	cache.set(key, { at: Date.now(), value });
	return value;
};

/**
 * Every job in the workflows of the repositories the GitHub Apps can see,
 * where each runs and whether it can move. Limited to `repos` when given.
 */
export const scanWorkflows = async (
	organizationId: string,
	options: { repos?: string[]; fresh?: boolean } = {},
): Promise<RepoWorkflows[]> => {
	const wanted = options.repos?.map((r) => r.toLowerCase());
	const caps = await moveCapabilities(organizationId);
	const providers = await providersOf(organizationId);
	const work: (() => Promise<RepoWorkflows>)[] = [];
	const seen = new Set<string>();
	for (const provider of providers) {
		const repos = await installationRepos(provider).catch(() => []);
		for (const repo of repos) {
			const lower = repo.fullName.toLowerCase();
			if (repo.archived || seen.has(lower)) continue;
			if (wanted && !wanted.includes(lower)) continue;
			seen.add(lower);
			work.push(() => scanRepo(provider, repo, caps, !!options.fresh));
		}
	}
	const queue = work.slice(0, MAX_REPOS);
	const out: RepoWorkflows[] = [];
	const worker = async () => {
		for (let next = queue.shift(); next; next = queue.shift())
			out.push(await next());
	};
	await Promise.all(Array.from({ length: 4 }, worker));
	return out.sort(
		(a, b) =>
			b.summary.movable - a.summary.movable || a.repo.localeCompare(b.repo),
	);
};

/** Repositories the services of a project are built from. */
export const projectRepos = async (
	organizationId: string,
	projectId: string,
): Promise<string[]> => [
	...new Set(
		(await ciLinkableServices(organizationId))
			.filter((s) => s.projectId === projectId && s.owner && s.repository)
			.map((s) => `${s.owner}/${s.repository}`.toLowerCase()),
	),
];

export class MissingGrantsError extends Error {
	constructor(readonly missing: string[]) {
		super(
			`The GitHub App needs ${missing.join(", ")} to open this pull request`,
		);
	}
}

/**
 * Opens one pull request that points the chosen jobs at Dokploy runners.
 * Re-reads the files at the default branch so the change applies to what
 * is there now, and touches only the runs-on lines.
 */
export const moveWorkflowJobs = async (
	organizationId: string,
	input: {
		githubId: string;
		repo: string;
		jobs: { path: string; jobId: string }[];
	},
): Promise<{ url: string; number: number; moved: number }> => {
	const provider = (await providersOf(organizationId)).find(
		(p) => p.githubId === input.githubId,
	);
	if (!provider)
		throw new Error("That GitHub connection isn't in this organization");
	const missing = missingMoveGrants(await installationGrants(provider));
	if (missing.length > 0) throw new MissingGrantsError(missing);
	const repos = await installationRepos(provider);
	const repo = repos.find(
		(r) => r.fullName.toLowerCase() === input.repo.toLowerCase(),
	);
	if (!repo) throw new Error("The GitHub App can't see this repository");
	const caps = await moveCapabilities(organizationId);
	const files = await readWorkflowFiles(
		provider,
		repo.owner,
		repo.name,
		repo.defaultBranch,
	);
	const changed: { path: string; content: string }[] = [];
	const lines: string[] = [];
	for (const file of files) {
		const picked = input.jobs.filter((j) => j.path === file.path);
		if (picked.length === 0) continue;
		const placements = classifyWorkflow(file.path, file.text, caps);
		const changes = picked.flatMap((p) => {
			const job = placements.find((j) => j.jobId === p.jobId);
			if (!job?.movable || !job.target) return [];
			lines.push(
				`- \`${job.jobId}\` in \`${file.path}\`: \`${job.runsOn}\` to \`[${job.target.join(", ")}]\``,
			);
			return [{ jobId: job.jobId, labels: job.target }];
		});
		if (changes.length === 0) continue;
		changed.push({
			path: file.path,
			content: rewriteRunsOn(file.text, changes),
		});
	}
	if (changed.length === 0)
		throw new Error("None of the picked jobs can move anymore; scan again");
	const pr = await openSecretPullRequest(provider, {
		owner: repo.owner,
		repo: repo.name,
		base: repo.defaultBranch,
		branch: `dokploy/move-to-dokploy-runners-${Date.now().toString(36)}`,
		title: "Run CI jobs on Dokploy runners",
		message: "Run CI jobs on Dokploy runners",
		body: [
			"This changes `runs-on` so these jobs run on your own servers through Dokploy. Nothing else in the files changes.",
			"",
			...lines,
			"",
			"Dokploy's runner image has fewer tools preinstalled than GitHub's hosted runners. If a step relied on one, add a setup step for it.",
		].join("\n"),
		files: changed,
	});
	for (const key of cache.keys())
		if (key.includes(`|${repo.fullName.toLowerCase()}|`)) cache.delete(key);
	return { ...pr, moved: lines.length };
};
