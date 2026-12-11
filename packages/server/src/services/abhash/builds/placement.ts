import { TRPCError } from "@trpc/server";
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { db } from "../../../db";
import { server } from "../../../db/schema";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { getSetting, setSetting } from "../flags";
import { quoteForShell } from "../ssh/elevate";

/** The Dokploy host, as a build or queue target. Same key as the queue's. */
export const HOST_TARGET = "__local__";

export type HostRoles = { build: boolean; deploy: boolean };
const HOST_ROLES_KEY = "host.roles";

export const getHostRoles = async (): Promise<HostRoles> => {
	const stored = await getSetting<Partial<HostRoles>>(HOST_ROLES_KEY, {}).catch(
		() => ({}),
	);
	return { build: true, deploy: true, ...stored };
};

export const saveHostRoles = (roles: HostRoles, updatedBy?: string) =>
	setSetting(HOST_ROLES_KEY, roles, updatedBy);

export type Pressure = {
	diskPercent: number;
	memPercent: number;
	loadPerCore: number;
};

// Memory counts what the kernel can't hand back (total minus available), so
// page cache doesn't make a healthy server look full.
const PRESSURE_PROBE = `df -P / | awk 'NR==2 {gsub("%","",$5); printf "%s ", $5}'; awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {if (t) printf "%.0f ", (t-a)/t*100}' /proc/meminfo; cores=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1); load=$(cut -d' ' -f1 /proc/loadavg); echo "$cores $load"`;

const PRESSURE_TTL_MS = 30_000;
const pressureCache = new Map<string, { at: number; value: Pressure | null }>();

export const parsePressure = (stdout: string): Pressure | null => {
	const [disk, mem, cores, load] = stdout.trim().split(/\s+/).map(Number);
	if (![disk, mem, cores, load].every((n) => Number.isFinite(n))) return null;
	return {
		diskPercent: disk as number,
		memPercent: mem as number,
		loadPerCore: (load as number) / Math.max(1, cores as number),
	};
};

/** Disk, memory and load for a server or the host; null when unknown. */
export const getPressure = async (target: string): Promise<Pressure | null> => {
	const hit = pressureCache.get(target);
	if (hit && Date.now() - hit.at < PRESSURE_TTL_MS) return hit.value;
	let value: Pressure | null = null;
	try {
		const { stdout } =
			target === HOST_TARGET
				? await execAsync(PRESSURE_PROBE)
				: await execAsyncRemote(target, PRESSURE_PROBE);
		value = parsePressure(stdout);
	} catch {
		value = null;
	}
	pressureCache.set(target, { at: Date.now(), value });
	return value;
};

export const HOLD_AT_PERCENT = 95;

/** Why a build should wait on this server, or null to go ahead. */
export const holdReason = (pressure: Pressure | null): string | null => {
	// An unknown reading never blocks: a probe that times out is not a full disk.
	if (!pressure) return null;
	if (pressure.diskPercent >= HOLD_AT_PERCENT)
		return `Disk is ${pressure.diskPercent}% full`;
	if (pressure.memPercent >= HOLD_AT_PERCENT)
		return `Memory is ${pressure.memPercent}% used`;
	return null;
};

export const busyScore = (pressure: Pressure | null, running: number) =>
	running * 100 +
	(pressure?.loadPerCore ?? 1) * 50 +
	(pressure?.memPercent ?? 50) * 0.5 +
	(pressure?.diskPercent ?? 50) * 0.2;

export type Placeable = {
	serverId: string | null;
	buildServerId: string | null;
	buildPlacement?: "host" | "auto" | null;
	sourceType: string;
	registryId?: string | null;
	buildRegistryId?: string | null;
	defaultRegistryId?: string | null;
	organizationId: string;
};

export type BuildChoice = { target: string; note?: string };

/**
 * Where an application builds: a server id, or HOST_TARGET. Building away
 * from the deploy server needs a registry to carry the image across, so
 * without one it builds where it deploys, as before.
 */
export const chooseBuildTarget = async (
	app: Placeable,
	running: (target: string) => number = () => 0,
): Promise<BuildChoice> => {
	const deployTarget = app.serverId ?? HOST_TARGET;
	const legacy = app.buildServerId ?? deployTarget;
	// Drop uploads land on the build server before the job is queued.
	if (!app.buildPlacement || app.sourceType === "drop")
		return { target: legacy };

	const hasRegistry = !!(
		app.registryId ||
		app.buildRegistryId ||
		app.defaultRegistryId
	);
	const across = (target: string, note?: string): BuildChoice =>
		target === deployTarget || hasRegistry
			? { target, note }
			: {
					target: deployTarget,
					note: "No registry is set, so it builds where it deploys.",
				};

	const roles = await getHostRoles();
	if (app.buildPlacement === "host") {
		if (!roles.build)
			return {
				target: legacy,
				note: "This server is set not to take builds.",
			};
		return across(HOST_TARGET, "Building on this server.");
	}

	const servers = await db.query.server.findMany({
		where: and(
			eq(server.organizationId, app.organizationId),
			ne(server.serverType, "deploy"),
			eq(server.serverStatus, "active"),
			isNotNull(server.sshKeyId),
		),
		columns: { serverId: true, name: true },
	});
	const candidates = [
		...(roles.build ? [{ id: HOST_TARGET, name: "this server" }] : []),
		...servers.map((s) => ({ id: s.serverId, name: s.name })),
	].filter((c) => c.id === deployTarget || hasRegistry);

	const scored = await Promise.all(
		candidates.map(async (c) => {
			const pressure = await getPressure(c.id);
			return {
				...c,
				hold: holdReason(pressure),
				score: busyScore(pressure, running(c.id)),
			};
		}),
	);
	const best = scored
		.filter((c) => !c.hold)
		.sort((a, b) => a.score - b.score)[0];
	if (!best)
		return {
			target: legacy,
			note: "Every build server is full or busy, so it builds where it would without a choice.",
		};
	return across(best.id, `Least busy build server: ${best.name}.`);
};

/** The server a build runs on (null for the host), honouring the queue's choice. */
export const buildServerFor = (
	app: { buildServerId: string | null; serverId: string | null },
	target?: string,
): string | null => {
	if (target === undefined) return app.buildServerId || app.serverId;
	return target === HOST_TARGET ? null : target;
};

export const buildNoteCommand = (note?: string) =>
	note ? `echo ${quoteForShell(`[build] ${note}`)};` : "";

/** New services can't land on the host once it is set not to run them. */
export const assertHostRunsServices = async (serverId?: string | null) => {
	if (serverId) return;
	if ((await getHostRoles()).deploy) return;
	throw new TRPCError({
		code: "BAD_REQUEST",
		message:
			"This server is set not to run services. Pick another server, or turn Runs services back on under Settings > Builds.",
	});
};
