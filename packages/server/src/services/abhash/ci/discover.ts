import { repoKey } from "./settings";

/**
 * A repository pushed within this window may have queued jobs for Dokploy
 * runners that nobody registered it for. Older repositories are left alone,
 * so a pass stays a handful of GitHub calls however many repositories the
 * GitHub App can see.
 */
export const DISCOVER_WINDOW_MS = 24 * 60 * 60_000;

/** How often an organization's GitHub Apps are checked for new repositories. */
export const DISCOVER_EVERY_MS = 60_000;

export type DiscoverableRepo = {
	fullName: string;
	archived: boolean;
	pushedAt: string | null;
};

/** Repositories worth asking GitHub about: recent, live and not registered. */
export const discoverCandidates = <T extends DiscoverableRepo>(
	repos: T[],
	registered: string[],
	now: number,
): T[] => {
	const known = new Set(registered.map(repoKey));
	return repos.filter((r) => {
		if (r.archived || known.has(repoKey(r.fullName))) return false;
		const pushed = r.pushedAt ? Date.parse(r.pushedAt) : Number.NaN;
		return Number.isFinite(pushed) && now - pushed <= DISCOVER_WINDOW_MS;
	});
};
