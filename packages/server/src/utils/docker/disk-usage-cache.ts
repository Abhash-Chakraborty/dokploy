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
// Bumped by forgetDockerOutput, so a scan that started before a cleanup can't
// store its numbers after it.
const generations = new Map<string, number>();

export const DISK_USAGE_TTL_MS = 60_000;
/** A shared scan that runs longer than this is given up on; the next caller starts a fresh one. */
export const SHARED_SCAN_MAX_MS = 4 * 60_000;

const serverKey = (serverId: string | null | undefined) =>
	serverId ?? "__local__";
const keyFor = (serverId: string | null | undefined, command: string) =>
	`${serverKey(serverId)}\n${command}`;

const runOnce = (serverId: string | null | undefined, command: string) => {
	const key = keyFor(serverId, command);
	const running = inFlight.get(key);
	if (running) return running;
	const generation = generations.get(serverKey(serverId)) ?? 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let givenUp = false;
	const scan = (async () => {
		// The process is killed at the limit too, so a scan given up on
		// doesn't keep running next to the fresh one that replaces it.
		const seconds = Math.ceil(SHARED_SCAN_MAX_MS / 1000);
		const { stdout } = serverId
			? await execAsyncRemote(
					serverId,
					`echo ${Buffer.from(command).toString("base64")} | base64 -d | timeout ${seconds} sh`,
				)
			: await execAsync(command, {
					// Verbose output lists every build-cache entry; Node's 1 MiB default overflows.
					maxBuffer: 64 * 1024 * 1024,
					timeout: SHARED_SCAN_MAX_MS,
				});
		// A scan given up on, or started before a cleanup, has nothing to tell later callers.
		if (
			!givenUp &&
			(generations.get(serverKey(serverId)) ?? 0) === generation
		) {
			recent.set(key, { at: Date.now(), stdout });
		}
		return stdout;
	})();
	const limit = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			givenUp = true;
			reject(
				new Error(
					`Docker didn't answer within ${SHARED_SCAN_MAX_MS / 1000} s on this server`,
				),
			);
		}, SHARED_SCAN_MAX_MS);
	});
	const started = Promise.race([scan, limit]).finally(() => {
		clearTimeout(timer);
		if (inFlight.get(key) === started) inFlight.delete(key);
	});
	// A scan given up on may still fail later; nobody is waiting for it then.
	scan.catch(() => {});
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

/**
 * Drop what is known about a server's disk, e.g. after a prune changed it:
 * remembered results, and scans still running, whose numbers are from before.
 */
export const forgetDockerOutput = (serverId?: string | null) => {
	const server = serverKey(serverId);
	generations.set(server, (generations.get(server) ?? 0) + 1);
	const prefix = `${server}\n`;
	for (const key of recent.keys()) {
		if (key.startsWith(prefix)) recent.delete(key);
	}
	for (const key of inFlight.keys()) {
		if (key.startsWith(prefix)) inFlight.delete(key);
	}
};

export const SYSTEM_DF_VERBOSE = "docker system df -v --format '{{json .}}'";
export const SYSTEM_DF = "docker system df --format '{{json .}}'";
