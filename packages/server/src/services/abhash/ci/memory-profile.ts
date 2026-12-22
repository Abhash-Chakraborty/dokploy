import { getSetting, setSetting } from "../flags";
import { repoKey } from "./settings";

/**
 * What a job really used, so the queue packs jobs by what they need instead
 * of by their size label. A dokploy-8cpu job may use 16 GB, but Playwright
 * shards peaked at 5-6 GB on 22.12, so reserving the label's 16 GB let one
 * job run on a 31 GB server that had 29 GB free.
 *
 * The container limit stays at the label's size, so a job that needs more
 * than it used before still gets it; the estimate only decides how many jobs
 * start side by side.
 */

/** Peaks kept per job; the estimate uses the highest of the recent ones. */
const KEEP_PEAKS = 8;
const RECENT_PEAKS = 5;
/** On top of the highest recent peak, for a run that needs a bit more. */
const PEAK_MARGIN = 1.25;
const PEAK_EXTRA_GB = 0.5;
const MIN_PLAN_GB = 1;
/** Profiles not seen for this long are dropped. */
const PROFILE_TTL_MS = 30 * 24 * 60 * 60_000;
const MAX_PROFILES = 2000;

export type MemoryProfile = {
	/** Peak memory of past runs in GB, newest last. */
	peaks: number[];
	at: string;
};

export type MemoryProfiles = Record<string, MemoryProfile>;

/**
 * One profile per repository and job name. Shards and matrix entries share
 * one ("shard 1/2" and "shard 2/2" do the same work), and so do runs of
 * every branch.
 */
export const profileKey = (repo: string, jobName: string | null): string =>
	`${repoKey(repo)}|${(jobName ?? "")
		.toLowerCase()
		.replace(/\b\d+\s*\/\s*\d+\b/g, "#")
		.replace(/\s+/g, " ")
		.trim()}`;

const roundUpHalf = (gb: number) => Math.ceil(gb * 2) / 2;

/**
 * Memory a job is planned with: its recent peak plus a margin, never above
 * the size it asked for. A job never seen before gets half its size, at
 * least 3 GB; the free-memory check covers a guess that is too low.
 */
export const planMemoryGb = (
	profile: MemoryProfile | undefined,
	askedGb: number,
): { gb: number; learned: boolean } => {
	const recent = (profile?.peaks ?? []).slice(-RECENT_PEAKS);
	if (recent.length === 0)
		return {
			gb: Math.min(askedGb, roundUpHalf(Math.max(3, askedGb / 2))),
			learned: false,
		};
	const peak = Math.max(...recent);
	return {
		gb: Math.min(
			askedGb,
			Math.max(MIN_PLAN_GB, roundUpHalf(peak * PEAK_MARGIN + PEAK_EXTRA_GB)),
		),
		learned: true,
	};
};

/** The profiles with one more peak, old and surplus ones dropped. */
export const addPeak = (
	profiles: MemoryProfiles,
	key: string,
	peakGb: number,
	now = Date.now(),
): MemoryProfiles => {
	const next: MemoryProfiles = {};
	for (const [k, p] of Object.entries(profiles))
		if (now - Date.parse(p.at) < PROFILE_TTL_MS) next[k] = p;
	const peaks = [...(next[key]?.peaks ?? []), Math.round(peakGb * 100) / 100];
	next[key] = {
		peaks: peaks.slice(-KEEP_PEAKS),
		at: new Date(now).toISOString(),
	};
	const keys = Object.keys(next);
	if (keys.length > MAX_PROFILES)
		for (const k of keys
			.sort((a, b) =>
				(next[a] as MemoryProfile).at.localeCompare(
					(next[b] as MemoryProfile).at,
				),
			)
			.slice(0, keys.length - MAX_PROFILES))
			delete next[k];
	return next;
};

/**
 * Parses what peakScript prints: the runner's and the Docker daemon's peak
 * in bytes. Together they are what the job used at most. Null without the
 * runner's: tests often run in the runner itself, so the daemon's alone
 * would plan the job too small.
 */
export const parsePeak = (stdout: string): number | null => {
	const [runner = 0, daemon = 0] = stdout
		.trim()
		.split(/\s+/)
		.map((n) => {
			const v = Number(n);
			return Number.isFinite(v) && v > 0 ? v : 0;
		});
	return runner > 0 ? (runner + daemon) / 1024 ** 3 : null;
};

const key = (organizationId: string) => `ci.memory:${organizationId}`;

export const getMemoryProfiles = async (
	organizationId: string,
): Promise<MemoryProfiles> => {
	const stored = await getSetting<MemoryProfiles>(key(organizationId), {});
	return stored && typeof stored === "object" ? stored : {};
};

const shared = globalThis as unknown as {
	__abhashCiMemoryWrite?: Promise<unknown>;
};

/** Stores a finished job's peak; writes go one at a time. */
export const recordPeak = (
	organizationId: string,
	profile: string,
	peakGb: number,
): Promise<void> => {
	const next = (shared.__abhashCiMemoryWrite ?? Promise.resolve()).then(
		async () => {
			const profiles = await getMemoryProfiles(organizationId);
			await setSetting(key(organizationId), addPeak(profiles, profile, peakGb));
		},
	);
	shared.__abhashCiMemoryWrite = next.catch(() => {});
	return next;
};
