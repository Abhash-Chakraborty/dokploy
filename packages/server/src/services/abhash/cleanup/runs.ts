import {
	and,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	sql,
} from "drizzle-orm";
import { scheduleJob } from "node-schedule";
import { z } from "zod";
import { IS_CLOUD, paths } from "../../../constants";
import { db } from "../../../db";
import {
	type AbhashJobActor,
	abhashCleanupRun,
	abhashJob,
	applications,
	type CleanupRunFreed,
	compose,
	deployments,
	libsql,
	mariadb,
	member,
	mongo,
	mounts,
	mysql,
	postgres,
	previewDeployments,
	redis,
	server,
} from "../../../db/schema";
import { forgetDockerOutput } from "../../../utils/docker/disk-usage-cache";
import {
	getDockerDiskUsage,
	parseSizeToBytes,
} from "../../../utils/docker/utils";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { getDokployUrl } from "../../admin";
import { enqueueJobForActor } from "../agents/approvals";
import { clearCacheScript } from "../ci/runner";
import { getSetting, isFlagEnabled, setSetting } from "../flags";
import { isRunningInProcess, runJobInProcess } from "../jobs/inline";
import { defineJob, type JobRow } from "../jobs/registry";
import { areJobWorkersRunning } from "../jobs/worker";
import { sendFactsNotification } from "../notify";
import { getPlatformDefaults } from "../platform-defaults";
import { quoteForShell } from "../ssh/elevate";
import {
	getTidyPolicy,
	runTidy,
	runTidyStep,
	type TidyCategory,
	tidyPreview,
	tidyStepOn,
} from "../upkeep/tidy";
import {
	buildCacheScript,
	type CacheVolume,
	CLEANUP_ORDER,
	type CleanupCategory,
	type CleanupTrigger,
	cacheEvictionOrder,
	ciCacheInventoryScript,
	ciContainersScript,
	imagesScript,
	logFilesScript,
	MEASURE_SCRIPT,
	orphanLogFiles,
	orphanVolumes,
	type PressureOverride,
	type PressurePolicy,
	parseCacheInventory,
	parseDiskReading,
	parseLogFiles,
	parseVolumes,
	pressureDue,
	removeVolumeScript,
	resolvePressurePolicy,
	runCleanupSteps,
	VOLUMES_SCRIPT,
} from "./pressure";
import {
	applyCleanupEvent,
	type CleanupProgress,
	cleanupPercent,
	finishCleanupProgress,
	initialCleanupProgress,
} from "./progress";
import { cleanupReport } from "./smart-prune";
import {
	type CleanupSteps,
	DANGLING_IMAGES_SCRIPT,
	getCleanupSteps,
	parseStepsPreview,
	STEPS_PREVIEW_SCRIPT,
	stoppedContainersScript,
	UNUSED_VOLUMES_SCRIPT,
} from "./steps";

export type CleanupRun = typeof abhashCleanupRun.$inferSelect;

const run = (serverId: string | null, command: string) =>
	serverId ? execAsyncRemote(serverId, command) : execAsync(command);

const policyKey = (serverId: string | null) =>
	`cleanup.pressure.${serverId ?? "local"}`;

const formatBytes = (bytes: number) => {
	if (bytes < 1024) return `${bytes} B`;
	const units = ["KB", "MB", "GB", "TB"];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
};

const roleOf = async (serverId: string | null) => {
	if (!serverId) return "host" as const;
	const row = await db.query.server.findFirst({
		where: eq(server.serverId, serverId),
		columns: { serverType: true },
	});
	return row?.serverType ?? "deploy";
};

export const getPressurePolicy = async (
	serverId: string | null,
): Promise<PressurePolicy> =>
	resolvePressurePolicy(
		await roleOf(serverId),
		await getSetting<PressureOverride | null>(policyKey(serverId), null),
	);

export const setPressurePolicy = async (
	serverId: string | null,
	override: PressureOverride,
	userId?: string,
) => {
	await setSetting(policyKey(serverId), override, userId);
	return getPressurePolicy(serverId);
};

export const measureDisk = async (serverId: string | null) =>
	parseDiskReading((await run(serverId, MEASURE_SCRIPT)).stdout);

const ciCaches = async (serverId: string | null): Promise<CacheVolume[]> => {
	const { helperImage } = await getPlatformDefaults();
	return parseCacheInventory(
		(await run(serverId, ciCacheInventoryScript(helperImage))).stdout,
	);
};

const evictCaches = async (serverId: string | null, threshold: number) => {
	for (const volume of cacheEvictionOrder(await ciCaches(serverId))) {
		if ((await measureDisk(serverId)).percent < threshold) return;
		await run(serverId, clearCacheScript(volume.name));
	}
};

const orphanLogs = async (serverId: string | null) => {
	const { LOGS_PATH } = paths(!!serverId);
	const files = parseLogFiles(
		(await run(serverId, logFilesScript(LOGS_PATH))).stdout,
	);
	if (files.length === 0) return [];
	const kept = new Set(
		(await db.select({ path: deployments.logPath }).from(deployments)).map(
			(row) => row.path,
		),
	);
	return orphanLogFiles(files, kept, LOGS_PATH);
};

const removeLogs = async (serverId: string | null) => {
	const files = await orphanLogs(serverId);
	for (let i = 0; i < files.length; i += 200) {
		const chunk = files
			.slice(i, i + 200)
			.map((file) => quoteForShell(file.path));
		await run(serverId, `rm -f -- ${chunk.join(" ")}`);
	}
};

const TIDY_STEPS = new Set<CleanupCategory>([
	"platformImages",
	"containerLogs",
	"journal",
	"packages",
]);

/** Why a step stays out of every cleanup on this server, or undefined to run it. */
export const offReason = (
	category: CleanupCategory,
	steps: CleanupSteps,
	tidy: Awaited<ReturnType<typeof getTidyPolicy>>,
): string | undefined => {
	if (TIDY_STEPS.has(category)) {
		if (!tidy.enabled) return "Off: system tidy is off on this server";
		return tidyStepOn(tidy, category as TidyCategory)
			? undefined
			: "Off on this server";
	}
	if (category === "buildCache" && !steps.buildCache)
		return "Off on this server";
	if (category === "images" && steps.images === "off")
		return "Off on this server";
	if (category === "containers" && !steps.containers)
		return "Off on this server";
	if (category === "volumes" && !steps.volumes) return "Off on this server";
	return undefined;
};

const execCategory = async (
	serverId: string | null,
	category: CleanupCategory,
	threshold: number,
	steps: CleanupSteps,
) => {
	switch (category) {
		case "buildCache":
			await run(serverId, buildCacheScript());
			return;
		case "containers":
			await run(serverId, stoppedContainersScript(steps.protect));
			return;
		case "images":
			await run(
				serverId,
				steps.images === "dangling"
					? DANGLING_IMAGES_SCRIPT
					: imagesScript((await getPlatformDefaults()).cleanup),
			);
			return;
		case "volumes":
			await run(serverId, UNUSED_VOLUMES_SCRIPT);
			return;
		case "ciContainers":
			await run(serverId, ciContainersScript());
			return;
		case "ciCaches":
			await evictCaches(serverId, threshold);
			return;
		case "logs":
			await removeLogs(serverId);
			return;
		case "platformImages":
		case "containerLogs":
		case "journal":
		case "packages":
			await runTidyStep(serverId, category);
			return;
		default:
			return;
	}
};

const ownerOrganization = async () =>
	(
		await db.query.member.findFirst({
			where: eq(member.role, "owner"),
			columns: { organizationId: true },
		})
	)?.organizationId ?? null;

const organizationOf = async (serverId: string | null) => {
	if (!serverId) return ownerOrganization();
	const row = await db.query.server.findFirst({
		where: eq(server.serverId, serverId),
		columns: { organizationId: true },
	});
	return row?.organizationId ?? null;
};

const serverName = async (serverId: string | null) => {
	if (!serverId) return "Dokploy host";
	const row = await db.query.server.findFirst({
		where: eq(server.serverId, serverId),
		columns: { name: true },
	});
	return row?.name ?? serverId;
};

const record = async (values: typeof abhashCleanupRun.$inferInsert) => {
	const [row] = await db.insert(abhashCleanupRun).values(values).returning();
	return row as CleanupRun;
};

const sumFreed = (freed: CleanupRunFreed) =>
	Object.values(freed).reduce((sum, bytes) => sum + (bytes ?? 0), 0);

const notifyDiskFull = async (
	organizationId: string,
	serverId: string | null,
	row: CleanupRun,
) => {
	const baseUrl = await getDokployUrl().catch(() => null);
	return sendFactsNotification(organizationId, {
		title: `Disk almost full: ${await serverName(serverId)}`,
		event: "disk-almost-full",
		facts: [
			{ name: "Server", value: await serverName(serverId) },
			{ name: "Disk", value: `${row.diskAfter}% used` },
			{ name: "Threshold", value: `${row.threshold}%` },
			{ name: "Freed by cleanup", value: formatBytes(row.freedBytes) },
			{
				name: "What's left",
				value:
					"Remove volumes of deleted services, move services off, or grow the disk.",
			},
			...(baseUrl
				? [{ name: "Open", value: `${baseUrl}/dashboard/servers` }]
				: []),
		],
	});
};

// One map per process; Next.js bundles routes separately.
const sharedRunning = globalThis as unknown as {
	__abhashCleanupRunning?: Map<string, Exclude<CleanupTrigger, "schedule">>;
};
sharedRunning.__abhashCleanupRunning ??= new Map();
const running = sharedRunning.__abhashCleanupRunning;
// Servers a "Clean now" request is being admitted for, per process.
const sharedAdmitting = globalThis as unknown as {
	__abhashCleanupAdmitting?: Set<string>;
};
sharedAdmitting.__abhashCleanupAdmitting ??= new Set();
const admitting = sharedAdmitting.__abhashCleanupAdmitting;

const BUSY_MESSAGE: Record<Exclude<CleanupTrigger, "schedule">, string> = {
	manual:
		"A cleanup is already running on this server. Its progress shows in the cleanup window.",
	pressure:
		"A cleanup started by disk pressure is running on this server. Try again once it finishes.",
};

export class CleanupBusyError extends Error {
	constructor(trigger: Exclude<CleanupTrigger, "schedule"> = "manual") {
		super(BUSY_MESSAGE[trigger]);
	}
}

/** What started the cleanup running in this process on a server, if any. */
export const cleanupRunningHere = (serverId: string | null) =>
	running.get(serverId ?? "local") ?? null;

/** Runs the ordered steps on one server and records what each freed. */
export const runCleanup = async (input: {
	organizationId: string;
	serverId: string | null;
	trigger: Exclude<CleanupTrigger, "schedule">;
	log?: (line: string) => void;
	/** Gets the whole state after every change, for a dialog to follow. */
	onProgress?: (progress: CleanupProgress) => Promise<void> | void;
	signal?: AbortSignal;
}): Promise<CleanupRun> => {
	const key = input.serverId ?? "local";
	const busy = running.get(key);
	if (busy) throw new CleanupBusyError(busy);
	running.set(key, input.trigger);
	const log = input.log ?? (() => {});
	let progress = initialCleanupProgress(CLEANUP_ORDER, null);
	const report = async (next: CleanupProgress) => {
		progress = next;
		await Promise.resolve(input.onProgress?.(next)).catch(() => undefined);
	};
	try {
		const policy = await getPressurePolicy(input.serverId);
		const [steps, tidy] = await Promise.all([
			getCleanupSteps(input.serverId),
			getTidyPolicy(input.serverId),
		]);
		await report({ ...progress, threshold: policy.threshold });
		const outcome = await runCleanupSteps({
			trigger: input.trigger,
			threshold: policy.threshold,
			signal: input.signal,
			measure: () => measureDisk(input.serverId),
			skip: (category) => offReason(category, steps, tidy),
			exec: async (category) => {
				await execCategory(input.serverId, category, policy.threshold, steps);
			},
			onEvent: async (event) => {
				if (event.type === "running") log(`Cleaning ${event.category}`);
				if (event.type === "finished") {
					log(
						event.error
							? `${event.category} failed: ${event.error}`
							: `${event.category} freed ${formatBytes(event.freedBytes)}`,
					);
				}
				await report(applyCleanupEvent(progress, event));
			},
		});
		const freedBytes = sumFreed(outcome.freed);
		log(
			`Disk ${outcome.before.percent}% -> ${outcome.after.percent}%, freed ${formatBytes(freedBytes)}`,
		);
		const row = await record({
			organizationId: input.organizationId,
			serverId: input.serverId,
			trigger: input.trigger,
			// A stopped run keeps what it freed but doesn't count as done.
			status:
				outcome.stopped || (outcome.errors.length && !freedBytes)
					? "failed"
					: "done",
			diskBefore: outcome.before.percent,
			diskAfter: outcome.after.percent,
			threshold: policy.threshold,
			freed: outcome.freed,
			freedBytes,
			message: outcome.errors.join("\n") || null,
		});
		if (
			input.trigger === "pressure" &&
			outcome.after.percent >= policy.threshold
		) {
			await notifyDiskFull(input.organizationId, input.serverId, row).catch(
				() => 0,
			);
		}
		await report(
			finishCleanupProgress(progress, {
				status: row.status,
				runId: row.id,
				diskAfter: row.diskAfter,
				...(outcome.stopped ? { error: `Stopped: ${outcome.stopped}` } : {}),
			}),
		);
		return row;
	} catch (error) {
		if (error instanceof CleanupBusyError) throw error;
		const message = error instanceof Error ? error.message : String(error);
		log(`Cleanup failed: ${message}`);
		const row = await record({
			organizationId: input.organizationId,
			serverId: input.serverId,
			trigger: input.trigger,
			status: "failed",
			message,
		});
		await report(
			finishCleanupProgress(progress, {
				status: "failed",
				runId: row.id,
				error: message,
			}),
		);
		return row;
	} finally {
		running.delete(key);
		// Sizes remembered from before the cleanup are wrong now.
		forgetDockerOutput(input.serverId);
	}
};

const DF_CATEGORY: Record<string, keyof CleanupRunFreed> = {
	Images: "images",
	Containers: "containers",
	"Build Cache": "buildCache",
};

const dockerUsage = async (serverId: string | null) => {
	const usage = await getDockerDiskUsage(serverId ?? undefined).catch(() => []);
	const out: CleanupRunFreed = {};
	for (const item of usage) {
		const category = DF_CATEGORY[item.type];
		if (category) out[category] = item.sizeBytes;
	}
	return out;
};

/** Wraps the nightly cleanup so it lands in the same report as the others. */
export const recordScheduledCleanup = async (
	serverId: string | null,
	organizationId: string | null,
	cleanup: () => Promise<unknown>,
) => {
	const org = organizationId ?? (await organizationOf(serverId));
	const before = await measureDisk(serverId).catch(() => null);
	const usageBefore = await dockerUsage(serverId);
	let error: string | null = null;
	try {
		await cleanup();
		await runTidy(serverId);
	} catch (caught) {
		error = caught instanceof Error ? caught.message : String(caught);
	}
	if (!org) return;
	const after = await measureDisk(serverId).catch(() => null);
	const usageAfter = await dockerUsage(serverId);
	const freed: CleanupRunFreed = {};
	for (const [category, bytes] of Object.entries(usageBefore) as [
		keyof CleanupRunFreed,
		number,
	][]) {
		freed[category] = Math.max(0, bytes - (usageAfter[category] ?? bytes));
	}
	await record({
		organizationId: org,
		serverId,
		trigger: "schedule",
		status: error ? "failed" : "done",
		diskBefore: before?.percent ?? null,
		diskAfter: after?.percent ?? null,
		threshold: (await getPressurePolicy(serverId)).threshold,
		freed,
		freedBytes:
			before && after
				? Math.max(0, before.usedBytes - after.usedBytes)
				: sumFreed(freed),
		message: error,
	}).catch(() => undefined);
};

const lastPressureRun = (serverId: string | null) =>
	db.query.abhashCleanupRun.findFirst({
		where: and(
			serverId
				? eq(abhashCleanupRun.serverId, serverId)
				: isNull(abhashCleanupRun.serverId),
			eq(abhashCleanupRun.trigger, "pressure"),
		),
		orderBy: desc(abhashCleanupRun.createdAt),
		columns: { createdAt: true, diskAfter: true, threshold: true },
	});

const checkOne = async (serverId: string | null, organizationId: string) => {
	const policy = await getPressurePolicy(serverId);
	if (!policy.enabled) return null;
	const disk = await measureDisk(serverId);
	const due = pressureDue({
		percent: disk.percent,
		threshold: policy.threshold,
		lastRun: (await lastPressureRun(serverId)) ?? null,
		now: Date.now(),
	});
	if (!due) return null;
	return runCleanup({ organizationId, serverId, trigger: "pressure" });
};

/** One pass over every server whose cleanup on disk pressure is on. */
export const checkDiskPressure = async () => {
	const targets: { serverId: string | null; organizationId: string }[] = [];
	if (!IS_CLOUD) {
		const owner = await ownerOrganization();
		if (owner) targets.push({ serverId: null, organizationId: owner });
	}
	const remote = await db.query.server.findMany({
		where: and(eq(server.serverStatus, "active"), isNotNull(server.sshKeyId)),
		columns: { serverId: true, organizationId: true },
	});
	targets.push(...remote);
	for (const target of targets) {
		await checkOne(target.serverId, target.organizationId).catch((error) =>
			console.error(
				`[cleanup] disk check on ${target.serverId ?? "host"} failed:`,
				error instanceof Error ? error.message : error,
			),
		);
	}
};

let watchStarted = false;

/**
 * In this process rather than the job engine, so it also runs when
 * background jobs are off: a full disk stops deploys either way.
 */
export const startDiskPressureWatch = () => {
	if (watchStarted) return;
	watchStarted = true;
	scheduleJob("cleanup-disk-pressure", "*/10 * * * *", () => {
		void checkDiskPressure().catch(() => undefined);
	});
	void import("../upkeep/watch")
		.then((module) => module.startUpkeepWatch())
		.catch(() => undefined);
	void import("../mesh/watch")
		.then((module) => module.startMeshWatch())
		.catch(() => undefined);
};

export type CleanupPreviewItem = {
	category: CleanupCategory;
	count: number;
	bytes: number;
	/** Only removed while the disk is over the threshold. */
	onlyWhenFull?: boolean;
	/** System tidy: only removed when tidying is on for the server. */
	tidy?: boolean;
	/** Why no cleanup on this server removes it, when that's the case. */
	off?: string;
	/** Exactly what goes, for steps where names help (containers, volumes). */
	remove?: string[];
	/** What the step leaves on purpose, such as protected containers. */
	keep?: string[];
};

const DANGLING_SIZE_SCRIPT =
	"docker image ls -q --no-trunc --filter dangling=true 2>/dev/null | sort -u | xargs -r docker image inspect --format '{{.Size}}' 2>/dev/null | awk '{s+=$1; n++} END {print n+0, s+0}'";

export const cleanupPreview = async (serverId: string | null) => {
	const policy = await getPressurePolicy(serverId);
	const defaults = await getPlatformDefaults();
	const steps = await getCleanupSteps(serverId);
	const [disk, report, ciContainers, caches, logs, tidy, named, dangling] =
		await Promise.all([
			// A disk reading that fails leaves the rest of the preview usable.
			measureDisk(serverId).catch(() => null),
			run(serverId, cleanupReport({ ...defaults.cleanup, imageAgeHours: 24 }))
				.then((result) => {
					const line = result.stdout.trim().split("\n").pop() ?? "{}";
					return JSON.parse(line) as {
						images?: number;
						imageBytes?: number;
						buildCache?: string;
					};
				})
				.catch(
					() =>
						({}) as {
							images?: number;
							imageBytes?: number;
							buildCache?: string;
						},
				),
			run(
				serverId,
				"docker ps -aq --filter label=com.abhash.ci=1 --filter status=exited --filter status=created --filter status=dead | wc -l",
			)
				.then((result) => Number(result.stdout.trim()) || 0)
				.catch(() => 0),
			ciCaches(serverId).catch(() => [] as CacheVolume[]),
			orphanLogs(serverId).catch(() => []),
			tidyPreview(serverId),
			run(serverId, STEPS_PREVIEW_SCRIPT(steps.protect))
				.then((result) => parseStepsPreview(result.stdout))
				.catch(() => parseStepsPreview("")),
			run(serverId, DANGLING_SIZE_SCRIPT)
				.then((result) => {
					const [count = 0, bytes = 0] = result.stdout
						.trim()
						.split(/\s+/)
						.map(Number);
					return { count: count || 0, bytes: bytes || 0 };
				})
				.catch(() => ({ count: 0, bytes: 0 })),
		]);
	const reclaimableCache = (report.buildCache ?? "").split("|")[1] ?? "";
	const evictable = cacheEvictionOrder(caches);
	const base: CleanupPreviewItem[] = [
		{
			category: "buildCache",
			count: reclaimableCache ? 1 : 0,
			bytes: parseSizeToBytes(reclaimableCache.split(" ")[0] ?? ""),
		},
		{
			category: "containers",
			count: named.containers.remove.length,
			bytes: 0,
			remove: named.containers.remove.slice(0, 100),
			keep: named.containers.keep.slice(0, 100),
		},
		steps.images === "dangling"
			? { category: "images", count: dangling.count, bytes: dangling.bytes }
			: {
					category: "images",
					count: report.images ?? 0,
					bytes: report.imageBytes ?? 0,
				},
		{ category: "ciContainers", count: ciContainers, bytes: 0 },
		{
			category: "ciCaches",
			count: evictable.length,
			bytes: evictable.reduce((sum, volume) => sum + volume.sizeBytes, 0),
			onlyWhenFull: true,
		},
		{
			category: "logs",
			count: logs.length,
			bytes: logs.reduce((sum, file) => sum + file.sizeBytes, 0),
		},
		{
			category: "platformImages",
			count: tidy.images.length,
			bytes: tidy.imageBytes,
			tidy: true,
		},
		{
			category: "containerLogs",
			count: tidy.containerLogFiles,
			bytes: tidy.containerLogFreeBytes,
			tidy: true,
		},
		{
			category: "journal",
			count: tidy.journalFreeBytes > 0 ? 1 : 0,
			bytes: tidy.journalFreeBytes,
			tidy: true,
		},
		{
			category: "packages",
			count: tidy.packageCacheBytes > 0 ? 1 : 0,
			bytes: tidy.packageCacheBytes,
			tidy: true,
		},
		{
			category: "volumes",
			count: named.volumes.length,
			bytes: 0,
			remove: named.volumes.slice(0, 100),
		},
	];
	const items: CleanupPreviewItem[] = base.map((item) => {
		const off = offReason(item.category, steps, tidy.policy);
		return off ? { ...item, off } : item;
	});
	return { disk, policy, tidy, steps, items };
};

const SERVICE_TABLES = [
	applications,
	compose,
	postgres,
	mysql,
	mariadb,
	mongo,
	redis,
	libsql,
	previewDeployments,
] as const;

const knownAppNames = async () => {
	const names = new Set<string>();
	for (const table of SERVICE_TABLES) {
		for (const row of await db.select({ appName: table.appName }).from(table)) {
			if (row.appName) names.add(row.appName);
		}
	}
	return names;
};

const knownVolumeNames = async () =>
	new Set(
		(
			await db
				.select({ name: mounts.volumeName })
				.from(mounts)
				.where(isNotNull(mounts.volumeName))
		).map((row) => row.name as string),
	);

/** Volumes made for Dokploy services that were deleted. Never removed on their own. */
export const listOrphanVolumes = async (serverId: string | null) => {
	const volumes = parseVolumes((await run(serverId, VOLUMES_SCRIPT)).stdout);
	return orphanVolumes(
		volumes,
		await knownAppNames(),
		await knownVolumeNames(),
	);
};

export const removeOrphanVolume = async (
	serverId: string | null,
	name: string,
) => {
	const orphans = await listOrphanVolumes(serverId);
	if (!orphans.some((volume) => volume.name === name)) {
		throw new Error(
			"That volume is in use or belongs to a service that still exists",
		);
	}
	const { stdout } = await run(serverId, removeVolumeScript(name));
	const result = stdout.trim();
	if (result === "busy") throw new Error("A container started using it");
	return { removed: result === "removed" };
};

export const cleanupHistory = (
	organizationId: string,
	serverId: string | null,
	limit = 20,
) =>
	db.query.abhashCleanupRun.findMany({
		where: and(
			eq(abhashCleanupRun.organizationId, organizationId),
			serverId
				? eq(abhashCleanupRun.serverId, serverId)
				: isNull(abhashCleanupRun.serverId),
		),
		orderBy: desc(abhashCleanupRun.createdAt),
		limit,
	});

/** Totals for the Servers page over the last week. */
export const cleanupSummary = async (
	organizationId: string,
	serverIds: string[] | null,
) => {
	const since = new Date(Date.now() - 7 * 24 * 60 * 60_000);
	const rows = await db.query.abhashCleanupRun.findMany({
		where: and(
			eq(abhashCleanupRun.organizationId, organizationId),
			gte(abhashCleanupRun.createdAt, since),
			...(serverIds ? [inArray(abhashCleanupRun.serverId, serverIds)] : []),
		),
		orderBy: desc(abhashCleanupRun.createdAt),
		columns: {
			serverId: true,
			trigger: true,
			status: true,
			freedBytes: true,
			diskAfter: true,
			threshold: true,
			createdAt: true,
		},
	});
	const latest = new Map<string, (typeof rows)[number]>();
	for (const row of rows) {
		const key = row.serverId ?? "local";
		if (!latest.has(key)) latest.set(key, row);
	}
	return {
		runs: rows.length,
		pressureRuns: rows.filter((row) => row.trigger === "pressure").length,
		freedBytes: rows.reduce((sum, row) => sum + row.freedBytes, 0),
		lastRunAt: rows[0]?.createdAt ?? null,
		stillFull: [...latest.values()].filter(
			(row) =>
				row.diskAfter !== null &&
				row.threshold !== null &&
				row.diskAfter >= row.threshold,
		).length,
	};
};

export const CLEANUP_JOB = "servers.cleanup";

const cleanupJobInput = z.object({
	organizationId: z.string(),
	serverId: z.string().min(1).nullable(),
	serverName: z.string(),
});

const saveProgress = async (jobId: string, progress: CleanupProgress) => {
	await db
		.update(abhashJob)
		.set({ result: progress, progress: cleanupPercent(progress) })
		.where(eq(abhashJob.id, jobId));
};

export const cleanupJob = defineJob({
	type: CLEANUP_JOB,
	queue: "abhash-infra",
	input: cleanupJobInput,
	title: (input) => `Clean up disk on ${input.serverName}`,
	target: (input) =>
		input.serverId ? { type: "server", id: input.serverId } : null,
	lock: (input) => ({ key: `cleanup:${input.serverId ?? "local"}`, limit: 1 }),
	destructive: true,
	timeoutMs: 60 * 60_000,
	run: async ({ job, input, log, signal }) => {
		let last: CleanupProgress | null = null;
		const row = await runCleanup({
			organizationId: input.organizationId,
			serverId: input.serverId,
			trigger: "manual",
			signal,
			log: (line) => void log(line),
			onProgress: async (progress) => {
				last = progress;
				await saveProgress(job.id, progress);
			},
		});
		// Failing the job keeps the per-step state saved above as its result.
		if (row.status === "failed") {
			throw new Error(row.message || "The cleanup failed");
		}
		return last;
	},
});

const ACTIVE_JOB = new Set<JobRow["status"]>(["queued", "running"]);

/** The newest manual cleanup job for a server, running or finished. */
const latestCleanupJob = async (
	organizationId: string,
	serverId: string | null,
) =>
	(await db.query.abhashJob.findFirst({
		where: and(
			eq(abhashJob.organizationId, organizationId),
			eq(abhashJob.type, CLEANUP_JOB),
			serverId
				? sql`${abhashJob.input}->>'serverId' = ${serverId}`
				: sql`${abhashJob.input}->>'serverId' is null`,
		),
		orderBy: desc(abhashJob.createdAt),
	})) ?? null;

/**
 * A run left "running" by a restart of Dokploy would block the server
 * forever when the job engine is off, since only the engine reconciles.
 */
const settleStale = async (job: JobRow): Promise<JobRow> => {
	if (job.status !== "queued" && job.status !== "running") return job;
	if (areJobWorkersRunning() || isRunningInProcess(job.id)) return job;
	const error = "Dokploy restarted while this cleanup was running";
	const finishedAt = new Date();
	// Only if it is still as read: the job may have finished in between.
	const [updated] = await db
		.update(abhashJob)
		.set({ status: "interrupted", error, finishedAt })
		.where(and(eq(abhashJob.id, job.id), eq(abhashJob.status, job.status)))
		.returning();
	if (updated) return updated;
	return (
		(await db.query.abhashJob.findFirst({ where: eq(abhashJob.id, job.id) })) ??
		job
	);
};

/** Results saved before steps were tracked hold a cleanup history row. */
const isCleanupProgress = (value: unknown): value is CleanupProgress =>
	!!value &&
	typeof value === "object" &&
	Array.isArray((value as { steps?: unknown }).steps);

export type CleanupJobView = {
	jobId: string;
	status: JobRow["status"];
	error: string | null;
	createdAt: Date;
	startedAt: Date | null;
	finishedAt: Date | null;
	progress: CleanupProgress;
};

/** What the cleanup dialog shows about the newest manual run on a server. */
export const currentCleanup = async (
	organizationId: string,
	serverId: string | null,
): Promise<CleanupJobView | null> => {
	const found = await latestCleanupJob(organizationId, serverId);
	if (!found) return null;
	const job = await settleStale(found);
	const stored = isCleanupProgress(job.result)
		? job.result
		: initialCleanupProgress(CLEANUP_ORDER, null);
	// A job that ended without finishing its steps (restart, timeout, a
	// crash) must not leave a step spinning in the dialog.
	const progress =
		ACTIVE_JOB.has(job.status) || stored.finished
			? stored
			: finishCleanupProgress(
					stored,
					{
						status: "failed",
						error: job.status === "interrupted" ? null : job.error,
					},
					job.finishedAt ?? new Date(),
				);
	return {
		jobId: job.id,
		status: job.status,
		error: job.error,
		createdAt: job.createdAt,
		startedAt: job.startedAt,
		finishedAt: job.finishedAt,
		progress,
	};
};

/**
 * "Clean now" runs as a background job, so the request returns at once and
 * the dialog follows the job. With the job engine off the same job runs in
 * this process. An agent's request always goes through the engine, so a
 * person can approve it first.
 */
export const startCleanup = async (
	input: z.infer<typeof cleanupJobInput>,
	actor: AbhashJobActor,
) => {
	const key = input.serverId ?? "local";
	const here = cleanupRunningHere(input.serverId);
	if (here) throw new CleanupBusyError(here);
	// Held from the first check until the job row exists, so two requests
	// at once can't both get through.
	if (admitting.has(key)) throw new CleanupBusyError("manual");
	admitting.add(key);
	try {
		const latest = await latestCleanupJob(input.organizationId, input.serverId);
		if (latest && ACTIVE_JOB.has((await settleStale(latest)).status)) {
			throw new CleanupBusyError("manual");
		}
		if (actor.type !== "user" || (await isFlagEnabled("jobs.enabled"))) {
			const queued = await enqueueJobForActor(CLEANUP_JOB, input, {
				actor,
				organizationId: input.organizationId,
			});
			return {
				jobId: queued.job?.id ?? null,
				approvalId: queued.approval?.id ?? null,
			};
		}
		const job = await runJobInProcess(CLEANUP_JOB, input, {
			actor,
			organizationId: input.organizationId,
		});
		return { jobId: job.id, approvalId: null };
	} finally {
		admitting.delete(key);
	}
};
