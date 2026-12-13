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
const failures = new Map<string, { at: number; message: string }>();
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
			failures.delete(key);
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
	started.catch((error: unknown) => {
		if ((generations.get(serverKey(serverId)) ?? 0) !== generation) return;
		failures.set(key, {
			at: Date.now(),
			message: error instanceof Error ? error.message : String(error),
		});
	});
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

/** How long a read waits for a scan before answering with what it has. */
export const PEEK_WAIT_MS = 2_000;
/** After a failed scan with nothing cached, reads report the failure for this long before trying again. */
export const FAILED_SCAN_HOLD_MS = 30_000;

export type DockerOutputPeek = {
	/** The last output, possibly older than `maxAgeMs`; null when no scan has finished yet. */
	stdout: string | null;
	/** A scan is running in the background and a later read will see its result. */
	scanning: boolean;
	/** When `stdout` was read from Docker, in epoch ms. */
	at: number | null;
};

/**
 * Like {@link sharedDockerOutput}, but never holds the caller for the whole
 * scan. It answers within `waitMs` with the last result, however old, and
 * leaves a fresh scan running in the background when that result is older
 * than `maxAgeMs`. Panels poll while `scanning` is true, so a slow
 * `docker system df` no longer ties up one of the browser's six connections.
 */
export const peekDockerOutput = async (
	serverId: string | null | undefined,
	command: string,
	{
		maxAgeMs = DISK_USAGE_TTL_MS,
		waitMs = PEEK_WAIT_MS,
	}: { maxAgeMs?: number; waitMs?: number } = {},
): Promise<DockerOutputPeek> => {
	const key = keyFor(serverId, command);
	const hit = recent.get(key);
	if (hit && Date.now() - hit.at < maxAgeMs) {
		return { stdout: hit.stdout, scanning: inFlight.has(key), at: hit.at };
	}
	const failed = failures.get(key);
	if (
		!inFlight.has(key) &&
		failed &&
		Date.now() - failed.at < FAILED_SCAN_HOLD_MS
	) {
		if (hit) return { stdout: hit.stdout, scanning: false, at: hit.at };
		throw new Error(failed.message);
	}
	const scan = runOnce(serverId, command);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const waited = new Promise<"waiting">((resolve) => {
		timer = setTimeout(() => resolve("waiting"), waitMs);
	});
	try {
		const outcome = await Promise.race([scan, waited]);
		if (outcome !== "waiting") {
			return {
				stdout: outcome,
				scanning: false,
				at: recent.get(key)?.at ?? Date.now(),
			};
		}
	} catch (error) {
		if (hit) return { stdout: hit.stdout, scanning: false, at: hit.at };
		throw error;
	} finally {
		clearTimeout(timer);
	}
	return { stdout: hit?.stdout ?? null, scanning: true, at: hit?.at ?? null };
};

/** What a panel gets from a slow Docker read: the last result and whether a newer one is on its way. */
export type ScanResult<T> = {
	data: T | null;
	scanning: boolean;
	updatedAt: number | null;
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
	for (const key of failures.keys()) {
		if (key.startsWith(prefix)) failures.delete(key);
	}
	for (const key of inFlight.keys()) {
		if (key.startsWith(prefix)) inFlight.delete(key);
	}
};

export const SYSTEM_DF_VERBOSE = "docker system df -v --format '{{json .}}'";

const DECIMAL_UNITS: Record<string, number> = {
	B: 1,
	KB: 1e3,
	MB: 1e6,
	GB: 1e9,
	TB: 1e12,
	PB: 1e15,
};

/** Bytes in a `docker system df` size such as "12kB" or "12kB (virtual 180MB)", which are decimal. */
export const dfBytes = (value: unknown): number => {
	const raw = (typeof value === "string" ? value : "").split("(")[0]?.trim();
	const match = raw?.match(/^([\d.]+)\s*([KMGTP]?B)$/i);
	if (!match) return 0;
	const bytes =
		Number(match[1]) * (DECIMAL_UNITS[(match[2] ?? "").toUpperCase()] ?? 0);
	return Number.isFinite(bytes) ? Math.round(bytes) : 0;
};

/** The size format Docker prints (go-units HumanSize): decimal units, four significant digits. */
export const dfSize = (bytes: number): string => {
	const units = ["B", "kB", "MB", "GB", "TB", "PB"];
	let value = Math.max(0, bytes);
	let unit = 0;
	while (value >= 1000 && unit < units.length - 1) {
		value /= 1000;
		unit++;
	}
	return `${Number(value.toPrecision(4))}${units[unit]}`;
};
