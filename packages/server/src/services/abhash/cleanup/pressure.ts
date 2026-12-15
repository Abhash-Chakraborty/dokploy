import { CI_CACHE_LABEL, CI_LABEL } from "../ci/runner";
import { quoteForShell } from "../ssh/elevate";
import { type CleanupPolicy, safeImagePrune } from "./smart-prune";

export type CleanupTrigger = "schedule" | "pressure" | "manual";

export type CleanupCategory =
	| "buildCache"
	| "images"
	| "containers"
	| "ciContainers"
	| "ciCaches"
	| "logs"
	| "platformImages"
	| "containerLogs"
	| "journal"
	| "packages"
	| "volumes";

/**
 * Cheapest to rebuild first; CI caches only go while the disk stays full.
 * Stopped containers go before images so their images can follow, and only
 * where the server's cleanup steps allow it; the same for unused volumes.
 */
export const CLEANUP_ORDER: CleanupCategory[] = [
	"buildCache",
	"containers",
	"images",
	"platformImages",
	"ciContainers",
	"ciCaches",
	"logs",
	"containerLogs",
	"journal",
	"packages",
	"volumes",
];

export const DEFAULT_PRESSURE_THRESHOLD = 85;
/** A run that brought the disk under the line waits this long before another. */
export const PRESSURE_COOLDOWN_MS = 30 * 60_000;
/** A run that could not get under the line waits longer, so it doesn't loop or re-alert. */
export const PRESSURE_STUCK_COOLDOWN_MS = 6 * 60 * 60_000;
/** Images younger than this stay, even unused: a deploy may be about to start them. */
export const PRESSURE_IMAGE_AGE_HOURS = 24;

export type PressureOverride = { enabled?: boolean; threshold?: number };

export type PressurePolicy = {
	enabled: boolean;
	threshold: number;
	/** True when the switch hasn't been set and the server type decided. */
	defaulted: boolean;
};

export type ServerRole = "deploy" | "build" | "both" | "host";

export const clampThreshold = (value: number | undefined) =>
	Math.min(
		98,
		Math.max(
			50,
			Math.round(
				Number.isFinite(value) ? (value as number) : DEFAULT_PRESSURE_THRESHOLD,
			),
		),
	);

/** On by default where builds run and fill the disk; opt-in everywhere else. */
export const resolvePressurePolicy = (
	role: ServerRole,
	override?: PressureOverride | null,
): PressurePolicy => {
	const byRole = role === "build" || role === "both";
	return {
		enabled: override?.enabled ?? byRole,
		threshold: clampThreshold(override?.threshold),
		defaulted: override?.enabled === undefined,
	};
};

export type LastPressureRun = {
	createdAt: Date;
	diskAfter: number | null;
	threshold: number | null;
};

export const pressureDue = (input: {
	percent: number | null | undefined;
	threshold: number;
	lastRun: LastPressureRun | null;
	now: number;
}): boolean => {
	const { percent, threshold, lastRun, now } = input;
	if (percent === null || percent === undefined || !Number.isFinite(percent))
		return false;
	if (percent < threshold) return false;
	if (!lastRun) return true;
	const age = now - lastRun.createdAt.getTime();
	if (age < PRESSURE_COOLDOWN_MS) return false;
	const stuck =
		lastRun.diskAfter !== null &&
		lastRun.diskAfter >= (lastRun.threshold ?? threshold);
	return !(stuck && age < PRESSURE_STUCK_COOLDOWN_MS);
};

export type DiskReading = {
	usedBytes: number;
	totalBytes: number;
	percent: number;
};

export type StepOutcome = {
	before: DiskReading;
	after: DiskReading;
	freed: Partial<Record<CleanupCategory, number>>;
	ran: CleanupCategory[];
	errors: string[];
	/** Why the run stopped before its last step (a timeout or a cancel). */
	stopped?: string;
};

/** What a cleanup reports while it runs, so a person can follow it. */
export type CleanupStepEvent =
	| { type: "measured"; disk: DiskReading }
	| { type: "running"; category: CleanupCategory }
	| {
			type: "finished";
			category: CleanupCategory;
			freedBytes: number;
			disk: DiskReading;
			error?: string;
	  }
	| { type: "skipped"; category: CleanupCategory; reason: string };

/**
 * Runs the steps in order and measures the disk after each, so the report
 * says what each one gave back. A pressure run stops as soon as the disk is
 * under the line; CI caches only go while it is over the line, whatever
 * started the run, since they make the next CI job fast.
 */
export const runCleanupSteps = async (input: {
	trigger: CleanupTrigger;
	threshold: number;
	measure: () => Promise<DiskReading>;
	exec: (category: CleanupCategory) => Promise<void>;
	order?: CleanupCategory[];
	/** A reason to leave a step out, such as being off for this server. */
	skip?: (category: CleanupCategory) => string | undefined;
	/** Called around every step. A listener that throws is ignored. */
	onEvent?: (event: CleanupStepEvent) => Promise<void> | void;
	/** Checked between steps: a step that already started runs to its end. */
	signal?: AbortSignal;
}): Promise<StepOutcome> => {
	const emit = async (event: CleanupStepEvent) => {
		try {
			await input.onEvent?.(event);
		} catch {
			// Progress is for the people watching; it never stops a cleanup.
		}
	};
	const before = await input.measure();
	await emit({ type: "measured", disk: before });
	let current = before;
	const freed: StepOutcome["freed"] = {};
	const ran: CleanupCategory[] = [];
	const errors: string[] = [];
	let stopped: string | undefined;
	for (const category of input.order ?? CLEANUP_ORDER) {
		const under = current.percent < input.threshold;
		if (input.signal?.aborted) {
			const reason: unknown = input.signal.reason;
			stopped ??= reason instanceof Error ? reason.message : "Stopped";
			await emit({ type: "skipped", category, reason: "Stopped" });
			continue;
		}
		const off = input.skip?.(category);
		if (off) {
			await emit({ type: "skipped", category, reason: off });
			continue;
		}
		if (input.trigger === "pressure" && under) {
			await emit({
				type: "skipped",
				category,
				reason: `Disk already under ${input.threshold}%`,
			});
			continue;
		}
		if (category === "ciCaches" && under) {
			await emit({
				type: "skipped",
				category,
				reason: `Only while the disk is over ${input.threshold}%`,
			});
			continue;
		}
		await emit({ type: "running", category });
		let error: string | undefined;
		try {
			await input.exec(category);
		} catch (caught) {
			error = caught instanceof Error ? caught.message : String(caught);
			errors.push(`${category}: ${error}`);
		}
		ran.push(category);
		const next = await input.measure().catch(() => current);
		freed[category] = Math.max(0, current.usedBytes - next.usedBytes);
		current = next;
		await emit({
			type: "finished",
			category,
			freedBytes: freed[category] ?? 0,
			disk: next,
			...(error ? { error } : {}),
		});
	}
	return {
		before,
		after: current,
		freed,
		ran,
		errors: stopped ? [...errors, `Stopped: ${stopped}`] : errors,
		...(stopped ? { stopped } : {}),
	};
};

// Docker's data dir, falling back to / where it isn't visible, such as from
// inside the Dokploy container.
export const MEASURE_SCRIPT = `d=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null); { df -Pk "\${d:-/}" 2>/dev/null || df -Pk / 2>/dev/null; } | awk 'NR==2{gsub("%","",$5); print $3, $2, $5}'`;

export const parseDiskReading = (stdout: string): DiskReading => {
	const [used, total, pct] = stdout.trim().split(/\s+/).map(Number);
	if (!Number.isFinite(used) || !Number.isFinite(total) || !total) {
		throw new Error("Could not read the disk usage");
	}
	return {
		usedBytes: (used as number) * 1024,
		totalBytes: (total as number) * 1024,
		percent: Number.isFinite(pct)
			? (pct as number)
			: Math.ceil(((used as number) / (total as number)) * 100),
	};
};

export const buildCacheScript = () =>
	"docker builder prune --all --force >/dev/null 2>&1 || true";

/** Dangling first, then unused images older than a day; any container's image stays. */
export const imagesScript = (policy: CleanupPolicy) =>
	safeImagePrune({ ...policy, imageAgeHours: PRESSURE_IMAGE_AGE_HOURS });

/** Only CI containers that have exited, and CI networks nothing is attached to. */
export const ciContainersScript = () =>
	[
		`docker ps -aq --filter label=${CI_LABEL}=1 --filter status=exited --filter status=created --filter status=dead | xargs -r docker rm >/dev/null 2>&1 || true`,
		`docker network prune --force --filter label=${CI_LABEL}=1 >/dev/null 2>&1 || true`,
	].join("\n");

/** "<name> <last used, epoch s> <size, KB> <in use 0|1>" per CI cache volume. */
export const ciCacheInventoryScript = (helperImage: string) => {
	const probe =
		"stat -c %Y /c/.dokploy-last-used 2>/dev/null || echo 0; du -sk /c 2>/dev/null | cut -f1";
	return `
for v in $(docker volume ls -q --filter label=${CI_CACHE_LABEL}=1); do
  if [ -n "$(docker ps -aq --filter volume="$v")" ]; then echo "$v 0 0 1"; continue; fi
  set -- $(docker run --rm -v "$v":/c:ro --entrypoint sh ${quoteForShell(helperImage)} -c ${quoteForShell(probe)} 2>/dev/null | tr '\\n' ' ')
  echo "$v \${1:-0} \${2:-0} 0"
done
`;
};

export type CacheVolume = {
	name: string;
	lastUsed: number;
	sizeBytes: number;
	inUse: boolean;
};

export const parseCacheInventory = (stdout: string): CacheVolume[] =>
	stdout
		.split("\n")
		.map((line) => line.trim().split(/\s+/))
		.filter((parts) => parts.length === 4 && parts[0])
		.map(([name, used, kb, inUse]) => ({
			name: name as string,
			lastUsed: Number(used) || 0,
			sizeBytes: (Number(kb) || 0) * 1024,
			inUse: inUse === "1",
		}));

/** Least recently used first; a cache a container holds is never offered. */
export const cacheEvictionOrder = (volumes: CacheVolume[]): CacheVolume[] =>
	volumes
		.filter((volume) => !volume.inUse)
		.sort((a, b) => a.lastUsed - b.lastUsed || a.name.localeCompare(b.name));

export const logFilesScript = (logsPath: string) =>
	`[ -d ${quoteForShell(logsPath)} ] && find ${quoteForShell(logsPath)} -type f -name '*.log' -mmin +1440 -printf '%s %p\\n' 2>/dev/null || true`;

export type LogFile = { path: string; sizeBytes: number };

export const parseLogFiles = (stdout: string): LogFile[] =>
	stdout
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => {
			const space = line.indexOf(" ");
			return {
				sizeBytes: Number(line.slice(0, space)) || 0,
				path: line.slice(space + 1),
			};
		})
		.filter((file) => file.path.startsWith("/"));

/**
 * Deployment logs beyond the retention: files no kept deployment points at.
 * Each service keeps its last ten deployments; older rows are deleted, and
 * when removing a log failed the file stayed behind.
 */
export const orphanLogFiles = (
	files: LogFile[],
	keptPaths: Set<string>,
	logsPath: string,
): LogFile[] => {
	const root = logsPath.endsWith("/") ? logsPath : `${logsPath}/`;
	return files.filter(
		(file) =>
			file.path.startsWith(root) &&
			!file.path.includes("/../") &&
			!keptPaths.has(file.path),
	);
};

export const VOLUMES_SCRIPT = `
docker volume ls -q 2>/dev/null | while read -r v; do
  [ -z "$v" ] && continue
  inuse=0; [ -n "$(docker ps -aq --filter volume="$v")" ] && inuse=1
  labels=$(docker volume inspect --format '{{range $k, $val := .Labels}}{{$k}}={{$val}};{{end}}' "$v" 2>/dev/null)
  printf '%s\\t%s\\t%s\\n' "$v" "$inuse" "$labels"
done
`;

export type VolumeInfo = {
	name: string;
	inUse: boolean;
	labels: Record<string, string>;
};

export const parseVolumes = (stdout: string): VolumeInfo[] =>
	stdout
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => {
			const [name = "", inUse = "0", raw = ""] = line.split("\t");
			const labels: Record<string, string> = {};
			for (const pair of raw.split(";")) {
				const eq = pair.indexOf("=");
				if (eq > 0) labels[pair.slice(0, eq)] = pair.slice(eq + 1);
			}
			return { name: name.trim(), inUse: inUse.trim() === "1", labels };
		})
		.filter((volume) => volume.name);

const APP_NAME_SHAPE = /^[a-zA-Z0-9._-]+-[a-zA-Z0-9]{6}$/;

/** The Dokploy service a volume was made for, if its name or labels say. */
export const volumeOwner = (volume: VolumeInfo): string | null => {
	const label =
		volume.labels["com.docker.compose.project"] ??
		volume.labels["com.docker.stack.namespace"];
	const candidate =
		label ?? (volume.name.endsWith("-data") ? volume.name.slice(0, -5) : null);
	if (!candidate || !APP_NAME_SHAPE.test(candidate)) return null;
	return candidate;
};

export type OrphanVolume = { name: string; owner: string };

/**
 * Volumes made for a Dokploy service that no longer exists. Only listed for
 * a person to remove: a volume can hold the only copy of a database.
 */
export const orphanVolumes = (
	volumes: VolumeInfo[],
	knownAppNames: Set<string>,
	knownVolumeNames: Set<string>,
): OrphanVolume[] => {
	const out: OrphanVolume[] = [];
	for (const volume of volumes) {
		if (volume.inUse) continue;
		if (volume.name.startsWith("dokploy")) continue;
		if (volume.labels[CI_LABEL] || volume.labels[CI_CACHE_LABEL]) continue;
		if (knownVolumeNames.has(volume.name)) continue;
		const owner = volumeOwner(volume);
		if (!owner || knownAppNames.has(owner)) continue;
		out.push({ name: volume.name, owner });
	}
	return out.sort((a, b) => a.name.localeCompare(b.name));
};

export const removeVolumeScript = (name: string) => {
	const v = quoteForShell(name);
	return `if ! docker volume inspect ${v} >/dev/null 2>&1; then echo missing; elif [ -n "$(docker ps -aq --filter volume=${v})" ]; then echo busy; else docker volume rm ${v} >/dev/null && echo removed; fi`;
};
