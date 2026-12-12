import {
	and,
	asc,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
} from "drizzle-orm";
import { IS_CLOUD } from "../../../constants";
import { db } from "../../../db";
import {
	abhashDiskSample,
	abhashUsageSample,
	type DiskBreakdown,
	member,
	server,
} from "../../../db/schema";
import { getDockerDiskUsage } from "../../../utils/docker/utils";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { measureDisk } from "../cleanup/runs";
import { getPlatformDefaults } from "../platform-defaults";
import { quoteForShell } from "../ssh/elevate";
import { parseMemoryUsage, serviceOfContainer } from "./logic";
import { hostSizes } from "./tidy";

const run = (serverId: string | null, command: string) =>
	serverId ? execAsyncRemote(serverId, command) : execAsync(command);

export type UpkeepTarget = { serverId: string | null; organizationId: string };

/** The Dokploy host (self-hosted only) and every active server with a key. */
export const upkeepTargets = async (
	organizationId?: string,
): Promise<UpkeepTarget[]> => {
	const targets: UpkeepTarget[] = [];
	if (!IS_CLOUD) {
		const owner = await db.query.member.findFirst({
			where: eq(member.role, "owner"),
			columns: { organizationId: true },
		});
		if (owner && (!organizationId || owner.organizationId === organizationId)) {
			targets.push({ serverId: null, organizationId: owner.organizationId });
		}
	}
	const remote = await db.query.server.findMany({
		where: and(
			eq(server.serverStatus, "active"),
			isNotNull(server.sshKeyId),
			...(organizationId ? [eq(server.organizationId, organizationId)] : []),
		),
		columns: { serverId: true, organizationId: true },
	});
	return [...targets, ...remote];
};

/**
 * Bytes of container logs (`*-json.log`, rotated ones too) and whether the
 * daemon caps them. Read through a small container, so it works the same on
 * the host, where the Dokploy container can't see Docker's data dir.
 */
export const containerLogsScript = (helperImage: string) => `
d=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null); d=\${d:-/var/lib/docker}
docker run --rm --label com.abhash.upkeep=1 -v "$d/containers":/c:ro -v /etc/docker:/e:ro --entrypoint sh ${quoteForShell(helperImage)} -c ${quoteForShell(
	"s=$(find /c -type f -name '*-json.log*' -exec stat -c %s {} + 2>/dev/null | awk '{t+=$1} END {print t+0}'); l=0; grep -q max-size /e/daemon.json 2>/dev/null && l=1; echo \"${s:-0} $l\"",
)} 2>/dev/null || echo "0 0"
`;

export const measureContainerLogs = async (serverId: string | null) => {
	const { helperImage } = await getPlatformDefaults();
	const { stdout } = await run(serverId, containerLogsScript(helperImage));
	const [bytes = "0", limited = "0"] =
		stdout.trim().split("\n").pop()?.split(/\s+/) ?? [];
	return { bytes: Number(bytes) || 0, daemonLimited: limited === "1" };
};

const DF_KEYS: Record<string, keyof DiskBreakdown> = {
	Images: "images",
	"Local Volumes": "volumes",
	"Build Cache": "buildCache",
};

export const sampleDisk = async (target: UpkeepTarget) => {
	const disk = await measureDisk(target.serverId);
	const breakdown: DiskBreakdown = {};
	const [usage, logs, sizes] = await Promise.all([
		getDockerDiskUsage(target.serverId ?? undefined).catch(() => []),
		measureContainerLogs(target.serverId).catch(() => null),
		hostSizes(target.serverId).catch(() => null),
	]);
	for (const item of usage) {
		const key = DF_KEYS[item.type];
		if (key) breakdown[key] = item.sizeBytes;
	}
	if (logs) breakdown.containerLogs = logs.bytes;
	if (sizes) breakdown.journal = sizes.journalBytes;
	await db.insert(abhashDiskSample).values({
		organizationId: target.organizationId,
		serverId: target.serverId,
		usedBytes: disk.usedBytes,
		totalBytes: disk.totalBytes,
		breakdown,
	});
};

const STATS_SCRIPT =
	"docker stats --no-stream --format '{{.Name}}|{{.MemUsage}}|{{.CPUPerc}}' 2>/dev/null || true";

/** Peak memory and CPU per Swarm service right now, from one `docker stats`. */
export const parseStats = (stdout: string) => {
	const out = new Map<string, { memoryBytes: number; cpuPercent: number }>();
	for (const line of stdout.split("\n")) {
		const [name = "", memory = "", cpu = ""] = line.trim().split("|");
		if (!name || !name.includes(".")) continue;
		const service = serviceOfContainer(name);
		const memoryBytes = parseMemoryUsage(memory);
		const cpuPercent = Number.parseFloat(cpu) || 0;
		const prev = out.get(service);
		out.set(service, {
			memoryBytes: Math.max(prev?.memoryBytes ?? 0, memoryBytes),
			cpuPercent: Math.max(prev?.cpuPercent ?? 0, cpuPercent),
		});
	}
	return out;
};

export const sampleUsage = async (serverId: string | null) => {
	const stats = parseStats((await run(serverId, STATS_SCRIPT)).stdout);
	if (stats.size === 0) return;
	await db.insert(abhashUsageSample).values(
		[...stats].map(([appName, value]) => ({
			serverId,
			appName,
			memoryBytes: value.memoryBytes,
			cpuPercent: value.cpuPercent,
		})),
	);
};

const DISK_EVERY_MS = 6 * 60 * 60_000 - 5 * 60_000;

const lastDiskSample = (target: UpkeepTarget) =>
	db.query.abhashDiskSample.findFirst({
		where: and(
			eq(abhashDiskSample.organizationId, target.organizationId),
			target.serverId
				? eq(abhashDiskSample.serverId, target.serverId)
				: isNull(abhashDiskSample.serverId),
		),
		orderBy: desc(abhashDiskSample.createdAt),
		columns: { createdAt: true },
	});

/** One pass: memory every time, disk every six hours, old rows pruned. */
export const sampleAll = async () => {
	for (const target of await upkeepTargets()) {
		await sampleUsage(target.serverId).catch(() => undefined);
		const last = await lastDiskSample(target).catch(() => null);
		if (!last || Date.now() - last.createdAt.getTime() >= DISK_EVERY_MS) {
			await sampleDisk(target).catch((error) =>
				console.error(
					`[upkeep] disk sample on ${target.serverId ?? "host"} failed:`,
					error instanceof Error ? error.message : error,
				),
			);
		}
	}
	const day = 24 * 60 * 60_000;
	await db
		.delete(abhashDiskSample)
		.where(lt(abhashDiskSample.createdAt, new Date(Date.now() - 45 * day)))
		.catch(() => undefined);
	await db
		.delete(abhashUsageSample)
		.where(lt(abhashUsageSample.createdAt, new Date(Date.now() - 15 * day)))
		.catch(() => undefined);
};

export const diskSamples = (
	organizationId: string,
	serverId: string | null,
	days: number,
) =>
	db.query.abhashDiskSample.findMany({
		where: and(
			eq(abhashDiskSample.organizationId, organizationId),
			serverId
				? eq(abhashDiskSample.serverId, serverId)
				: isNull(abhashDiskSample.serverId),
			gte(abhashDiskSample.createdAt, new Date(Date.now() - days * 86_400_000)),
		),
		orderBy: asc(abhashDiskSample.createdAt),
	});

export const usageSamples = (appNames: string[], days: number) =>
	appNames.length === 0
		? Promise.resolve([])
		: db
				.select({
					appName: abhashUsageSample.appName,
					memoryBytes: abhashUsageSample.memoryBytes,
					createdAt: abhashUsageSample.createdAt,
				})
				.from(abhashUsageSample)
				.where(
					and(
						inArray(abhashUsageSample.appName, appNames),
						gte(
							abhashUsageSample.createdAt,
							new Date(Date.now() - days * 86_400_000),
						),
					),
				);
