import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { getSetting, setSetting } from "../flags";
import { getPlatformDefaults } from "../platform-defaults";
import { quoteForShell } from "../ssh/elevate";
import {
	capDaemonLogsScript,
	containerLogInventoryScript,
	containerLogTrimPlan,
	containerLogTrimScript,
	DEFAULT_LOG_LIMITS,
	oldPlatformImages,
	type PlatformImage,
	parseContainerLogInventory,
	parseDaemonCapState,
	parseDockerRoot,
} from "./logic";

export type TidyPolicy = {
	enabled: boolean;
	journalSizeMb: number;
	/** Per container; bigger logs get trimmed. 0 leaves them alone. */
	containerLogMaxMb: number;
};

export const DEFAULT_TIDY: TidyPolicy = {
	enabled: false,
	journalSizeMb: 500,
	containerLogMaxMb: DEFAULT_LOG_LIMITS.maxSizeMb * DEFAULT_LOG_LIMITS.maxFiles,
};

const tidyKey = (serverId: string | null) =>
	`cleanup.tidy.${serverId ?? "local"}`;

/**
 * Without its own cap, a server keeps what Docker's rotation already keeps:
 * the per-file size times the number of files. The cap is a total per
 * container, so using the per-file size alone would delete rotated logs.
 */
export const getTidyPolicy = async (
	serverId: string | null,
): Promise<TidyPolicy> => {
	const { containerLogs } = await getPlatformDefaults();
	return {
		...DEFAULT_TIDY,
		containerLogMaxMb:
			containerLogs.maxSizeMb * Math.max(1, containerLogs.maxFiles ?? 1),
		...(await getSetting<Partial<TidyPolicy> | null>(tidyKey(serverId), null)),
	};
};

export const setTidyPolicy = async (
	serverId: string | null,
	policy: TidyPolicy,
	userId?: string,
) => {
	await setSetting(tidyKey(serverId), policy, userId);
	return getTidyPolicy(serverId);
};

const run = (serverId: string | null, command: string) =>
	serverId ? execAsyncRemote(serverId, command) : execAsync(command);

/**
 * The journal and package caches live on the host, outside the Dokploy
 * container, so on the host they run in a throwaway container chrooted into
 * the host's root. Remote servers run them over SSH as root already.
 */
const onHost = async (serverId: string | null, command: string) => {
	if (serverId) return run(serverId, command);
	const { helperImage } = await getPlatformDefaults();
	return execAsync(
		`docker run --rm --privileged --label com.abhash.tidy=1 -v /:/host --entrypoint chroot ${quoteForShell(helperImage)} /host sh -c ${quoteForShell(command)}`,
	);
};

/**
 * Asked where Dokploy runs Docker commands, then handed to the script on
 * the host, since the chroot or SSH shell may not reach the daemon itself.
 */
const dockerRoot = async (serverId: string | null) =>
	parseDockerRoot(
		(
			await run(
				serverId,
				"docker info --format '{{.DockerRootDir}}' 2>/dev/null || true",
			).catch(() => ({ stdout: "" }))
		).stdout,
	);

export const containerLogInventory = async (serverId: string | null) =>
	parseContainerLogInventory(
		(
			await onHost(
				serverId,
				containerLogInventoryScript(await dockerRoot(serverId)),
			)
		).stdout,
	);

/**
 * Writes the org's container log limits into daemon.json when it has no log
 * settings. Docker is not restarted: containers created after its next
 * restart get the limits, the tidy trim keeps the others in check.
 */
export const capDaemonLogs = async (serverId: string | null) => {
	const { containerLogs } = await getPlatformDefaults();
	const limits =
		containerLogs.maxSizeMb > 0 ? containerLogs : DEFAULT_LOG_LIMITS;
	const { stdout } = await onHost(serverId, capDaemonLogsScript(limits));
	return { state: parseDaemonCapState(stdout), limits };
};

const SIZES_SCRIPT = `
j=$(du -sk /var/log/journal 2>/dev/null | cut -f1)
p=0
for d in /var/cache/apt/archives /var/cache/apk /var/cache/dnf /var/cache/yum; do
  [ -d "$d" ] && p=$((p + $(du -sk "$d" 2>/dev/null | cut -f1)))
done
echo "\${j:-0} $p"
`;

export const journalScript = (sizeMb: number) =>
	`command -v journalctl >/dev/null 2>&1 && journalctl --vacuum-size=${Math.max(16, Math.round(sizeMb))}M >/dev/null 2>&1; true`;

export const PACKAGES_SCRIPT = `
if command -v apt-get >/dev/null 2>&1; then apt-get clean >/dev/null 2>&1
elif command -v apk >/dev/null 2>&1; then apk cache clean >/dev/null 2>&1 || rm -rf /var/cache/apk/*
elif command -v dnf >/dev/null 2>&1; then dnf clean all >/dev/null 2>&1
elif command -v yum >/dev/null 2>&1; then yum clean all >/dev/null 2>&1
fi
true
`;

const IMAGES_SCRIPT = `
docker image ls -q --no-trunc 2>/dev/null | sort -u | xargs -r docker image inspect --format '{{.Id}}|{{join .RepoTags ","}}|{{.Created}}|{{.Size}}' 2>/dev/null
echo ---
docker ps -aq 2>/dev/null | xargs -r docker inspect --format '{{.Image}}' 2>/dev/null
`;

export const parseImageInventory = (stdout: string) => {
	const [imagePart = "", usedPart = ""] = stdout.split("\n---\n");
	const images: PlatformImage[] = [];
	for (const line of imagePart.split("\n")) {
		const [id = "", tags = "", created = "", size = "0"] = line
			.trim()
			.split("|");
		if (!id) continue;
		for (const ref of tags.split(",").filter(Boolean)) {
			const colon = ref.lastIndexOf(":");
			images.push({
				id,
				repository: colon > 0 ? ref.slice(0, colon) : ref,
				tag: colon > 0 ? ref.slice(colon + 1) : "latest",
				createdAt: Date.parse(created) || 0,
				sizeBytes: Number(size) || 0,
			});
		}
	}
	const inUse = new Set(
		usedPart
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean),
	);
	return { images, inUse };
};

const platformImagesToRemove = async (serverId: string | null) => {
	const { images, inUse } = parseImageInventory(
		(await run(serverId, IMAGES_SCRIPT)).stdout,
	);
	const remove = new Set(oldPlatformImages(images, inUse).map((i) => i.id));
	return images.filter((image) => remove.has(image.id));
};

export type TidyPreview = {
	policy: TidyPolicy;
	journalBytes: number;
	journalFreeBytes: number;
	packageCacheBytes: number;
	containerLogBytes: number;
	containerLogFreeBytes: number;
	/** Files a trim would cut or remove. */
	containerLogFiles: number;
	/** What daemon.json says about logs; null when it could not be read. */
	daemonLogs: "capped" | "custom" | "none" | null;
	images: { id: string; ref: string; sizeBytes: number }[];
	imageBytes: number;
};

export const hostSizes = async (serverId: string | null) => {
	const line =
		(await onHost(serverId, SIZES_SCRIPT)).stdout.trim().split("\n").pop() ??
		"0 0";
	const [journalKb = 0, packagesKb = 0] = line.split(/\s+/).map(Number);
	return {
		journalBytes: (journalKb || 0) * 1024,
		packageCacheBytes: (packagesKb || 0) * 1024,
	};
};

export const tidyPreview = async (
	serverId: string | null,
): Promise<TidyPreview> => {
	const policy = await getTidyPolicy(serverId);
	const [sizes, images, logs] = await Promise.all([
		hostSizes(serverId).catch(() => ({
			journalBytes: 0,
			packageCacheBytes: 0,
		})),
		platformImagesToRemove(serverId).catch(() => [] as PlatformImage[]),
		containerLogInventory(serverId).catch(() => ({
			files: [],
			daemon: null,
		})),
	]);
	const { journalBytes, packageCacheBytes } = sizes;
	const trim = containerLogTrimPlan(logs.files, policy.containerLogMaxMb);
	const unique = [
		...new Map(images.map((image) => [image.id, image])).values(),
	];
	return {
		policy,
		journalBytes,
		journalFreeBytes: Math.max(
			0,
			journalBytes - policy.journalSizeMb * 1024 * 1024,
		),
		packageCacheBytes,
		containerLogBytes: trim.totalBytes,
		containerLogFreeBytes: trim.freeBytes,
		containerLogFiles: trim.files,
		daemonLogs: logs.daemon,
		images: unique.map((image) => ({
			id: image.id,
			ref: `${image.repository}:${image.tag}`,
			sizeBytes: image.sizeBytes,
		})),
		imageBytes: unique.reduce((sum, image) => sum + image.sizeBytes, 0),
	};
};

export type TidyCategory =
	| "platformImages"
	| "containerLogs"
	| "journal"
	| "packages";

/** One tidy step. Does nothing unless tidying is on for the server. */
export const runTidyStep = async (
	serverId: string | null,
	category: TidyCategory,
) => {
	const policy = await getTidyPolicy(serverId);
	if (!policy.enabled) return;
	if (category === "journal") {
		await onHost(serverId, journalScript(policy.journalSizeMb));
	} else if (category === "packages") {
		await onHost(serverId, PACKAGES_SCRIPT);
	} else if (category === "containerLogs") {
		if (policy.containerLogMaxMb <= 0) return;
		await onHost(
			serverId,
			containerLogTrimScript(
				await dockerRoot(serverId),
				policy.containerLogMaxMb,
			),
		);
	} else {
		const refs = (await platformImagesToRemove(serverId)).map(
			(image) => `${image.repository}:${image.tag}`,
		);
		// By tag and without --force: Docker refuses an image a container
		// started using since the list was read.
		for (let i = 0; i < refs.length; i += 20) {
			const chunk = refs
				.slice(i, i + 20)
				.map(quoteForShell)
				.join(" ");
			await run(serverId, `docker image rm ${chunk} >/dev/null 2>&1 || true`);
		}
	}
};

export const runTidy = async (serverId: string | null) => {
	for (const category of [
		"platformImages",
		"containerLogs",
		"journal",
		"packages",
	] as const) {
		await runTidyStep(serverId, category).catch(() => undefined);
	}
};
