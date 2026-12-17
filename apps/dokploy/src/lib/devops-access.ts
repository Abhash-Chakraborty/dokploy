export type DevopsAreaKey = "shell" | "network" | "platform" | "access";

let open: DevopsAreaKey | null = null;
const listeners = new Set<() => void>();
// Queries retry and refetch on focus; a closed dialog stays closed for a while.
const dismissedAt = new Map<DevopsAreaKey, number>();
const QUIET_MS = 60_000;

const notify = () => {
	for (const listener of listeners) listener();
};

/** The area the API refused for lack of DevOps access, if that is why it failed. */
export const devopsAreaOfError = (error: unknown): DevopsAreaKey | null => {
	const area = (error as { data?: { devopsArea?: unknown } } | null)?.data
		?.devopsArea;
	return area === "shell" ||
		area === "network" ||
		area === "platform" ||
		area === "access"
		? area
		: null;
};

/**
 * Opens the request dialog for an area. `fromClick` is a person pressing a
 * locked button, which always opens it; a failed background call does not
 * reopen a dialog they just closed.
 */
export const askForDevopsAccess = (area: DevopsAreaKey, fromClick = false) => {
	if (open) return;
	const last = dismissedAt.get(area);
	if (!fromClick && last && Date.now() - last < QUIET_MS) return;
	open = area;
	notify();
};

export const closeDevopsAsk = () => {
	if (open) dismissedAt.set(open, Date.now());
	open = null;
	notify();
};

export const currentDevopsAsk = () => open;

export const subscribeDevopsAsk = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};
