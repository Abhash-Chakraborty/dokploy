/**
 * Every deploy replaces the hashed code files, so a tab opened before the
 * deploy asks for files that are gone and a lazy part of the page fails with
 * "error loading dynamically imported module". A reload fetches the new
 * files. It runs once per minute at most, so a file that is really missing
 * can't put the tab in a reload loop, and never when sessionStorage can't
 * hold that guard.
 */
const KEY = "dokploy.staleChunkReload";
const WINDOW_MS = 60_000;

const PATTERNS = [
	/error loading dynamically imported module/i,
	/failed to fetch dynamically imported module/i,
	/importing a module script failed/i,
	/unable to preload css/i,
];

export const isStaleChunkError = (error: unknown) => {
	const message = error instanceof Error ? error.message : String(error ?? "");
	return PATTERNS.some((pattern) => pattern.test(message));
};

export const shouldReload = (last: number | null, now: number) =>
	last === null || !Number.isFinite(last) || now - last > WINDOW_MS;

/** Reloads the page for a stale code file. Returns false when it held back. */
export const reloadForStaleChunk = () => {
	if (typeof window === "undefined") return false;
	// Without a stored guard a missing file could reload the tab forever, so
	// hold back whenever sessionStorage can't be read or written.
	let last: number | null = null;
	try {
		const stored = window.sessionStorage.getItem(KEY);
		last = stored ? Number(stored) : null;
	} catch {
		return false;
	}
	const now = Date.now();
	if (!shouldReload(last, now)) return false;
	try {
		window.sessionStorage.setItem(KEY, String(now));
		if (window.sessionStorage.getItem(KEY) !== String(now)) return false;
	} catch {
		return false;
	}
	window.location.reload();
	return true;
};

export const installStaleChunkReload = () => {
	if (typeof window === "undefined") return;
	window.addEventListener("vite:preloadError", (event) => {
		if (reloadForStaleChunk()) event.preventDefault();
	});
	window.addEventListener("unhandledrejection", (event) => {
		if (isStaleChunkError(event.reason)) reloadForStaleChunk();
	});
};
