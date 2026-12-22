import { z } from "zod";
import { getSetting, setSetting } from "../flags";

const image = z
	.string()
	.trim()
	.min(1)
	.max(255)
	.regex(/^[a-z0-9][a-z0-9._\-/:@]*$/i, "Not an image reference");

export const ciSettingsSchema = z.object({
	enabled: z.boolean().default(false),
	/** Server ids, or HOST_TARGET for the Dokploy host. */
	servers: z.array(z.string().min(1).max(64)).max(200).default([]),
	maxPerServer: z.number().int().min(1).max(32).default(2),
	maxTotal: z.number().int().min(1).max(256).default(4),
	cpus: z.number().min(0.5).max(128).default(2),
	memoryGb: z.number().min(1).max(512).default(4),
	cache: z.boolean().default(true),
	// GitHub stops a self-hosted job after 5 days; a stuck runner should not hold a slot that long.
	timeoutMinutes: z
		.number()
		.int()
		.min(10)
		.max(24 * 60)
		.default(360),
	runnerImage: image.default("ghcr.io/actions/actions-runner:latest"),
	dockerImage: image.default("docker:dind"),
	/** Run a GitHub Actions cache server on each CI server and point runners at it. */
	actionsCache: z.boolean().default(true),
	actionsCacheGb: z.number().int().min(1).max(2000).default(10),
	/** Runners kept started and waiting on each CI server. */
	warmRunners: z.number().int().min(0).max(16).default(0),
	/**
	 * How long a finished job's Docker daemon stays warm for the next job of
	 * the same repository; 0 removes it at once.
	 */
	reuseMinutes: z.number().int().min(0).max(120).default(10),
	/** How long a failed job's workspace stays for debugging; 0 removes it at once. */
	keepFailedMinutes: z
		.number()
		.int()
		.min(0)
		.max(24 * 60)
		.default(30),
	/** Runtime for runners: Docker's default, gVisor (runsc) or Kata, where installed. */
	isolation: z.enum(["docker", "gvisor", "kata"]).default("docker"),
	/** Macs reached over SSH that take macOS jobs; they never take Linux jobs. */
	macServers: z.array(z.string().min(1).max(64)).max(50).default([]),
	/** Ask GitHub for queued jobs, for a Dokploy that GitHub's webhooks can't reach. */
	pollGithub: z.boolean().default(true),
	/** A runner that hasn't started its job by then gets one retry, then fails. */
	startTimeoutMinutes: z.number().int().min(2).max(60).default(5),
	/** A job no server took within this time ends as expired. */
	queueTimeoutMinutes: z
		.number()
		.int()
		.min(5)
		.max(24 * 60)
		.default(120),
});

export type CiSettings = z.infer<typeof ciSettingsSchema>;

const repoName = z
	.string()
	.trim()
	.max(201)
	.regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "Use owner/name");

export const ciSecretMappingSchema = z.object({
	secretId: z.string().min(1),
	name: z
		.string()
		.regex(
			/^[A-Za-z_][A-Za-z0-9_]{0,99}$/,
			"Letters, digits and underscores, not starting with a digit",
		)
		.refine((n) => !n.toUpperCase().startsWith("GITHUB_"), {
			message: "GitHub reserves names starting with GITHUB_",
		}),
});

export const ciRepoSettingsSchema = z.object({
	repo: repoName,
	githubId: z.string().min(1).nullable().default(null),
	allowForks: z.boolean().default(false),
	noCache: z.boolean().default(false),
	/** Jobs of this repository that may run at once; null for no limit of its own. */
	maxConcurrent: z.number().int().min(1).max(64).nullable().default(null),
	/** Overrides the runner timeout for this repository. */
	timeoutMinutes: z
		.number()
		.int()
		.min(5)
		.max(24 * 60)
		.nullable()
		.default(null),
	/** Take a warm runner when one is ready, at the cost of a cold Docker layer cache. */
	warm: z.boolean().default(true),
	secrets: z.array(ciSecretMappingSchema).max(100).default([]),
	lastSyncAt: z.string().nullable().default(null),
	lastSyncError: z.string().nullable().default(null),
});

export type CiRepoSettings = z.infer<typeof ciRepoSettingsSchema>;

const settingsKey = (organizationId: string) => `ci.settings:${organizationId}`;
const reposKey = (organizationId: string) => `ci.repos:${organizationId}`;

export const repoKey = (repo: string): string => repo.trim().toLowerCase();

export const getCiSettings = async (
	organizationId: string,
): Promise<CiSettings> => {
	const stored = await getSetting<unknown>(settingsKey(organizationId), {});
	const parsed = ciSettingsSchema.safeParse(stored ?? {});
	return parsed.success ? parsed.data : ciSettingsSchema.parse({});
};

export const saveCiSettings = (
	organizationId: string,
	value: CiSettings,
	updatedBy?: string,
): Promise<void> =>
	setSetting(
		settingsKey(organizationId),
		ciSettingsSchema.parse(value),
		updatedBy,
	);

export const getCiRepos = async (
	organizationId: string,
): Promise<CiRepoSettings[]> => {
	const stored = await getSetting<unknown[]>(reposKey(organizationId), []);
	return (Array.isArray(stored) ? stored : []).flatMap((row) => {
		const parsed = ciRepoSettingsSchema.safeParse(row);
		return parsed.success ? [parsed.data] : [];
	});
};

export const getCiRepo = async (
	organizationId: string,
	repo: string,
): Promise<CiRepoSettings> =>
	(await getCiRepos(organizationId)).find(
		(r) => repoKey(r.repo) === repoKey(repo),
	) ?? ciRepoSettingsSchema.parse({ repo });

let reposWrite: Promise<unknown> = Promise.resolve();

/** Read-modify-write of one repository's row, one at a time. */
export const updateCiRepo = (
	organizationId: string,
	repo: string,
	change: (current: CiRepoSettings) => CiRepoSettings | null,
	updatedBy?: string,
): Promise<CiRepoSettings | null> => {
	const next = reposWrite.then(async () => {
		const rows = await getCiRepos(organizationId);
		const index = rows.findIndex((r) => repoKey(r.repo) === repoKey(repo));
		const current = rows[index] ?? ciRepoSettingsSchema.parse({ repo });
		const changed = change(current);
		const others = rows.filter((_, i) => i !== index);
		const saved = changed ? ciRepoSettingsSchema.parse(changed) : null;
		await setSetting(
			reposKey(organizationId),
			saved ? [...others, saved] : others,
			updatedBy,
		);
		return saved;
	});
	reposWrite = next.catch(() => {});
	return next;
};

export const ciInsightSettingsSchema = z.object({
	logDays: z.number().int().min(1).max(365).default(30),
	/** Stored job logs above this size lose their oldest first. */
	logMaxGb: z.number().min(0.1).max(500).default(5),
	explainAutomatically: z.boolean().default(false),
});

export type CiInsightSettings = z.infer<typeof ciInsightSettingsSchema>;

const insightKey = (organizationId: string) => `ci.insight:${organizationId}`;

export const getCiInsightSettings = async (
	organizationId: string,
): Promise<CiInsightSettings> => {
	const stored = await getSetting<unknown>(insightKey(organizationId), {});
	const parsed = ciInsightSettingsSchema.safeParse(stored ?? {});
	return parsed.success ? parsed.data : ciInsightSettingsSchema.parse({});
};

export const saveCiInsightSettings = (
	organizationId: string,
	value: CiInsightSettings,
	updatedBy?: string,
): Promise<void> =>
	setSetting(
		insightKey(organizationId),
		ciInsightSettingsSchema.parse(value),
		updatedBy,
	);
