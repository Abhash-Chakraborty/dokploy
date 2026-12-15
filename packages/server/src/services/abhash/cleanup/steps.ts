import { getSetting, setSetting } from "../flags";
import { getPlatformDefaults } from "../platform-defaults";
import { buildCachePrune, safeImagePrune } from "./smart-prune";

/**
 * Which Docker leftovers a server's cleanups may remove. Every cleanup on the
 * server follows it: the nightly one, the one on disk pressure and Clean now.
 */
export type ImageMode = "off" | "dangling" | "unused";

export type CleanupSteps = {
	/** Stopped containers, except protected ones. */
	containers: boolean;
	/** "dangling": untagged layers only. "unused": also unused images past the age. */
	images: ImageMode;
	imageAgeHours: number;
	buildCache: boolean;
	buildCacheAgeHours: number;
	buildCacheGb: number;
	/** Anonymous volumes no container uses. Named volumes are never pruned here. */
	volumes: boolean;
	/** Container names matching one of these are never removed. */
	protect: string[];
};

export type StoredCleanupSteps = Partial<CleanupSteps>;

/**
 * The defaults match what was safe to run by hand on every server: dangling
 * images and old build cache go, containers and volumes stay.
 */
export const DEFAULT_PROTECT = ["rollback-keep-*", "*-prev-*"];

/** Traefik must stay startable even when stopped, so it is always protected. */
export const ALWAYS_PROTECTED = ["dokploy-traefik", "dokploy-traefik-*"];

/** Docker's label for "keep this container", whatever its name. */
export const KEEP_LABEL = "dokploy.keep";

/**
 * Names are matched as shell patterns inside a `case`, so a pattern may only
 * hold characters a container name can have, plus * and ?. Anything else
 * would need quoting there.
 */
export const PROTECT_PATTERN = /^[A-Za-z0-9*?][A-Za-z0-9_.*?-]{0,127}$/;

export const isValidProtectPattern = (pattern: string) =>
	PROTECT_PATTERN.test(pattern);

const stepsKey = (serverId: string | null) =>
	`cleanup.steps.${serverId ?? "local"}`;

const int = (value: unknown, min: number, fallback: number) => {
	const n = Number(value);
	return Number.isFinite(n) ? Math.max(min, Math.floor(n)) : fallback;
};

/** Fills in what a stored row leaves out; ages and the cache cap come from Settings > Defaults. */
export const resolveCleanupSteps = (
	stored: StoredCleanupSteps | null | undefined,
	defaults: {
		imageAgeHours: number;
		buildCacheAgeHours: number;
		buildCacheGb: number;
	},
): CleanupSteps => {
	const s = stored ?? {};
	const images: ImageMode =
		s.images === "off" || s.images === "unused" || s.images === "dangling"
			? s.images
			: "dangling";
	return {
		containers: s.containers === true,
		images,
		imageAgeHours: int(s.imageAgeHours, 1, defaults.imageAgeHours),
		buildCache: s.buildCache !== false,
		buildCacheAgeHours: int(
			s.buildCacheAgeHours,
			1,
			defaults.buildCacheAgeHours,
		),
		buildCacheGb: int(s.buildCacheGb, 0, defaults.buildCacheGb),
		volumes: s.volumes === true,
		protect: Array.isArray(s.protect)
			? s.protect.filter(
					(p): p is string => typeof p === "string" && isValidProtectPattern(p),
				)
			: [...DEFAULT_PROTECT],
	};
};

export const getCleanupSteps = async (
	serverId: string | null,
): Promise<CleanupSteps> => {
	const { cleanup } = await getPlatformDefaults();
	// No database (first setup, a unit test) means the safe defaults.
	const stored = await getSetting<StoredCleanupSteps | null>(
		stepsKey(serverId),
		null,
	).catch(() => null);
	return resolveCleanupSteps(stored, cleanup);
};

export const setCleanupSteps = async (
	serverId: string | null,
	steps: CleanupSteps,
	userId?: string,
) => {
	const invalid = steps.protect.filter((p) => !isValidProtectPattern(p));
	if (invalid.length) {
		throw new Error(
			`Patterns may only use letters, digits, ".", "_", "-", "*" and "?": ${invalid.join(", ")}`,
		);
	}
	await setSetting(stepsKey(serverId), steps, userId);
	return getCleanupSteps(serverId);
};

/** The same rule the shell applies, for previews and tests. */
export const globMatches = (pattern: string, name: string) => {
	const source = pattern
		.split("")
		.map((ch) =>
			ch === "*"
				? ".*"
				: ch === "?"
					? "."
					: ch.replace(/[.\\^$+()[\]{}|]/g, "\\$&"),
		)
		.join("");
	return new RegExp(`^${source}$`).test(name);
};

export const protectReason = (
	container: { name: string; keepLabel?: string | null },
	protect: string[],
): string | null => {
	if (container.keepLabel === "true") return `label ${KEEP_LABEL}=true`;
	const builtin = ALWAYS_PROTECTED.find((p) => globMatches(p, container.name));
	if (builtin) return "Traefik";
	const pattern = protect.find((p) => globMatches(p, container.name));
	return pattern ? `matches ${pattern}` : null;
};

/** `case` alternatives; the patterns were checked against PROTECT_PATTERN. */
const casePatterns = (protect: string[]) =>
	[...ALWAYS_PROTECTED, ...protect.filter(isValidProtectPattern)].join("|");

/**
 * Stopped containers one by one, never `docker container prune`: a protected
 * name or the keep label stays. With `dryRun` it only prints what it would do:
 * "remove <name>" or "keep <name>".
 */
export const stoppedContainersScript = (
	protect: string[],
	options: { dryRun?: boolean } = {},
) => `
removed=0; kept=0
docker ps -a --filter status=exited --filter status=created --filter status=dead --format '{{.ID}}|{{.Names}}|{{.Label "${KEEP_LABEL}"}}' 2>/dev/null > /tmp/dokploy-stopped.$$ || true
while IFS='|' read -r id name keep; do
  [ -n "$id" ] || continue
  if [ "$keep" = "true" ]; then echo "keep $name"; kept=$((kept + 1)); continue; fi
  case "$name" in
    ${casePatterns(protect)}) echo "keep $name"; kept=$((kept + 1)); continue ;;
  esac
  ${options.dryRun ? 'echo "remove $name"' : 'docker rm "$id" >/dev/null 2>&1 && echo "remove $name"'}
  removed=$((removed + 1))
done < /tmp/dokploy-stopped.$$
rm -f /tmp/dokploy-stopped.$$
echo "Stopped containers: $removed removed, $kept protected."
`;

/** Untagged image layers; Docker keeps any a container still uses. */
export const DANGLING_IMAGES_SCRIPT =
	"docker image prune --force >/dev/null 2>&1 || true";

/**
 * Anonymous volumes no container uses, stopped ones included. Without --all,
 * `docker volume prune` leaves named volumes alone, which is where data lives.
 */
export const UNUSED_VOLUMES_SCRIPT =
	"docker volume prune --force >/dev/null 2>&1 || true";

export type DockerStep = "containers" | "images" | "buildCache" | "volumes";

/**
 * The shell for each Docker step this server allows, in the order they run:
 * containers first, so their images become free for the image step.
 */
export const dockerStepScripts = (
	steps: CleanupSteps,
): { step: DockerStep; script: string }[] => {
	const out: { step: DockerStep; script: string }[] = [];
	if (steps.containers)
		out.push({
			step: "containers",
			script: stoppedContainersScript(steps.protect),
		});
	if (steps.images === "dangling")
		out.push({ step: "images", script: DANGLING_IMAGES_SCRIPT });
	if (steps.images === "unused")
		out.push({
			step: "images",
			script: safeImagePrune({
				imageAgeHours: steps.imageAgeHours,
				buildCacheGb: steps.buildCacheGb,
				buildCacheAgeHours: steps.buildCacheAgeHours,
			}),
		});
	if (steps.buildCache)
		out.push({
			step: "buildCache",
			script: buildCachePrune({
				imageAgeHours: steps.imageAgeHours,
				buildCacheGb: steps.buildCacheGb,
				buildCacheAgeHours: steps.buildCacheAgeHours,
			}),
		});
	if (steps.volumes)
		out.push({ step: "volumes", script: UNUSED_VOLUMES_SCRIPT });
	return out;
};

/** Reads only: what the container and volume steps would remove right now. */
export const STEPS_PREVIEW_SCRIPT = (protect: string[]) => `
${stoppedContainersScript(protect, { dryRun: true })}
echo "--volumes--"
docker volume ls -q --filter dangling=true 2>/dev/null | while read -r v; do
  # Named volumes are never pruned here; Docker names anonymous ones with 64 hex characters.
  case "$v" in
    [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) if [ \${#v} -eq 64 ]; then echo "volume $v"; fi ;;
  esac
done
true
`;

export type StepsPreview = {
	containers: { remove: string[]; keep: string[] };
	volumes: string[];
};

export const parseStepsPreview = (stdout: string): StepsPreview => {
	const out: StepsPreview = {
		containers: { remove: [], keep: [] },
		volumes: [],
	};
	for (const line of stdout.split("\n")) {
		const [kind, ...rest] = line.trim().split(" ");
		const name = rest.join(" ");
		if (!name) continue;
		if (kind === "remove") out.containers.remove.push(name);
		else if (kind === "keep") out.containers.keep.push(name);
		else if (kind === "volume") out.volumes.push(name);
	}
	return out;
};
