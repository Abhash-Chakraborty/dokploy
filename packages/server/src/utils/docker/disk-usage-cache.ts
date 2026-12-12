import { execAsync, execAsyncRemote } from "../process/execAsync";

/**
 * `docker system df` sizes every volume, so on a server with large volumes it
 * takes 40 s or more. Several panels ask for it at once (volumes, build cache,
 * disk usage, prune preview) and the browser retries failed reads, which used
 * to start one more full scan per request. Callers share one run per server
 * and command, and display-only callers also reuse a recent result.
 */
const inFlight = new Map<string, Promise<string>>();
const recent = new Map<string, { at: number; stdout: string }>();

export const DISK_USAGE_TTL_MS = 60_000;

const keyFor = (serverId: string | null | undefined, command: string) =>
	`${serverId ?? "__local__"}\n${command}`;

const runOnce = (serverId: string | null | undefined, command: string) => {
	const key = keyFor(serverId, command);
	const running = inFlight.get(key);
	if (running) return running;
	const started = (async () => {
		const { stdout } = serverId
			? await execAsyncRemote(serverId, command)
			: await execAsync(command);
		recent.set(key, { at: Date.now(), stdout });
		return stdout;
	})().finally(() => inFlight.delete(key));
	inFlight.set(key, started);
	return started;
};

/**
 * Output of a slow, read-only Docker command. `maxAgeMs` 0 never reuses an
 * older result but still joins a run that is already going.
 */
export const sharedDockerOutput = async (
	serverId: string | null | undefined,
	command: string,
	maxAgeMs = DISK_USAGE_TTL_MS,
): Promise<string> => {
	if (maxAgeMs > 0) {
		const hit = recent.get(keyFor(serverId, command));
		if (hit && Date.now() - hit.at < maxAgeMs) return hit.stdout;
	}
	return runOnce(serverId, command);
};

/** Drop remembered results for a server, e.g. after a prune changed them. */
export const forgetDockerOutput = (serverId?: string | null) => {
	const prefix = `${serverId ?? "__local__"}\n`;
	for (const key of recent.keys()) {
		if (key.startsWith(prefix)) recent.delete(key);
	}
};

export const SYSTEM_DF_VERBOSE = "docker system df -v --format '{{json .}}'";
export const SYSTEM_DF = "docker system df --format '{{json .}}'";
