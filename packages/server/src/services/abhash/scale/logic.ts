export type PoolCandidate = {
	serverId: string;
	name: string;
	active: boolean;
	/** Free bytes on the Docker disk, when measured. */
	diskFreeBytes?: number | null;
	diskTotalBytes?: number | null;
	/** Available memory in bytes, when measured. */
	memoryFreeBytes?: number | null;
	memoryTotalBytes?: number | null;
	databases: number;
};

export type ScoredCandidate = PoolCandidate & {
	score: number;
	reason: string;
	usable: boolean;
};

const GIB = 1024 ** 3;

const formatGib = (bytes: number) =>
	bytes >= 10 * GIB
		? `${Math.round(bytes / GIB)} GB`
		: `${(bytes / GIB).toFixed(1)} GB`;

/**
 * Free disk counts most: a database that fills its disk stops taking writes,
 * while short memory only slows it down. Each database already on a server
 * costs a little, so two equal servers fill up in turns.
 */
export const scoreDatabaseServers = (
	candidates: PoolCandidate[],
): ScoredCandidate[] =>
	candidates
		.map((candidate) => {
			if (!candidate.active) {
				return {
					...candidate,
					score: -1,
					usable: false,
					reason: "Server is turned off",
				};
			}
			const disk = candidate.diskFreeBytes ?? null;
			const memory = candidate.memoryFreeBytes ?? null;
			if (disk !== null && disk < 2 * GIB) {
				return {
					...candidate,
					score: -1,
					usable: false,
					reason: `Only ${formatGib(disk)} disk free`,
				};
			}
			const diskScore = disk === null ? 0 : disk / GIB;
			const memoryScore = memory === null ? 0 : (memory / GIB) * 4;
			const score =
				Math.round((diskScore + memoryScore - candidate.databases * 2) * 10) /
				10;
			const parts: string[] = [];
			if (disk !== null) parts.push(`${formatGib(disk)} disk free`);
			if (memory !== null) parts.push(`${formatGib(memory)} memory free`);
			parts.push(
				`${candidate.databases} database${candidate.databases === 1 ? "" : "s"}`,
			);
			if (disk === null && memory === null) parts.unshift("Not measured yet");
			return { ...candidate, score, usable: true, reason: parts.join(", ") };
		})
		.sort(
			(a, b) =>
				Number(b.usable) - Number(a.usable) ||
				b.score - a.score ||
				a.databases - b.databases ||
				a.name.localeCompare(b.name),
		);

export const pickPoolServer = (candidates: PoolCandidate[]) => {
	const scored = scoreDatabaseServers(candidates);
	const best = scored.find((candidate) => candidate.usable) ?? null;
	return { best, scored };
};

export type MoveEngine =
	| "postgres"
	| "mysql"
	| "mariadb"
	| "mongo"
	| "redis"
	| "libsql";

export type MovePlan = {
	method: "dump-freeze" | "stop-copy";
	steps: string[];
	downtime: string;
	warnings: string[];
};

/**
 * Postgres copies while it keeps running, then freezes writes only for the
 * final copy. Everything else keeps the volume copy, which needs the
 * container stopped the whole time.
 */
export const planDatabaseMove = (input: {
	engine: MoveEngine;
	sameSwarm: boolean;
	sizeBytes?: number | null;
	extraDatabases?: number;
}): MovePlan => {
	const warnings: string[] = [];
	if (input.engine !== "postgres" || input.sameSwarm) {
		if (input.engine === "postgres" && input.sameSwarm) {
			warnings.push(
				"Both servers are in one Swarm, so a second copy can't run next to the first. The move stops the database while its volume is copied.",
			);
		}
		return {
			method: "stop-copy",
			steps: [
				"Stop the database",
				"Copy its volumes to the new server",
				"Start it on the new server",
			],
			downtime: "The whole copy",
			warnings,
		};
	}
	if (input.extraDatabases && input.extraDatabases > 0) {
		warnings.push(
			`${input.extraDatabases} other database${input.extraDatabases === 1 ? "" : "s"} in this instance will be copied too.`,
		);
	}
	const size = input.sizeBytes ?? null;
	const estimate =
		size === null
			? "About as long as one dump and restore"
			: size < 256 * 1024 ** 2
				? "A few seconds"
				: size < 4 * GIB
					? "Under a minute or two"
					: "Several minutes: the final copy is a full dump";
	return {
		method: "dump-freeze",
		steps: [
			"Start an empty copy on the new server",
			"Copy every database while the old one keeps running",
			"Freeze writes and close connections",
			"Copy again so nothing written meanwhile is lost",
			"Switch Dokploy to the new server and stop the old copy",
		],
		downtime: estimate,
		warnings,
	};
};

export type ReferenceTarget = {
	appName: string;
	port: number;
	databaseServerId: string | null;
};

export type ServiceEnv = {
	serviceType: "application" | "compose";
	serviceId: string;
	name: string;
	serverId: string | null;
	env: string | null;
};

export type FollowChange = {
	serviceType: ServiceEnv["serviceType"];
	serviceId: string;
	name: string;
	serverId: string | null;
	keys: string[];
	from: string;
	to: string | null;
	note: string;
};

const escapeRegExp = (value: string) =>
	value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const hostPattern = (appName: string) =>
	new RegExp(
		`(^|[^A-Za-z0-9_.-])${escapeRegExp(appName)}(:\\d+)?(?![A-Za-z0-9_-])`,
	);

/** Env keys whose value names the database's internal host. */
export const findReferencingKeys = (env: string | null, appName: string) => {
	if (!env) return [];
	const pattern = hostPattern(appName);
	const keys: string[] = [];
	for (const line of env.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eq = trimmed.indexOf("=");
		if (eq <= 0) continue;
		const key = trimmed
			.slice(0, eq)
			.replace(/^export\s+/, "")
			.trim();
		if (pattern.test(trimmed.slice(eq + 1))) keys.push(key);
	}
	return keys;
};

/**
 * Inside one server every service reaches the database by its app name. A
 * service on another server can only reach it on the new server's address
 * and the database's published port.
 */
export const planAppsFollow = (input: {
	database: ReferenceTarget;
	targetServerId: string | null;
	targetAddress: string | null;
	externalPort: number | null;
	services: ServiceEnv[];
}): FollowChange[] => {
	const changes: FollowChange[] = [];
	const internal = `${input.database.appName}:${input.database.port}`;
	for (const service of input.services) {
		const keys = findReferencingKeys(service.env, input.database.appName);
		if (keys.length === 0) continue;
		const sameServer =
			(service.serverId ?? null) === (input.targetServerId ?? null);
		if (sameServer) {
			changes.push({
				...pick(service),
				keys,
				from: internal,
				to: internal,
				note: "Same server as the database's new home: the address stays, a redeploy is enough",
			});
			continue;
		}
		if (!input.externalPort || !input.targetAddress) {
			changes.push({
				...pick(service),
				keys,
				from: internal,
				to: null,
				note: "Runs on another server. Give the database an external port so it can be reached there.",
			});
			continue;
		}
		changes.push({
			...pick(service),
			keys,
			from: internal,
			to: `${input.targetAddress}:${input.externalPort}`,
			note: "Runs on another server: it will use the new server's address and the published port",
		});
	}
	return changes;
};

const pick = (service: ServiceEnv) => ({
	serviceType: service.serviceType,
	serviceId: service.serviceId,
	name: service.name,
	serverId: service.serverId,
});

/** Rewrites the host (and port, when given) in the named keys only. */
export const rewriteEnv = (
	env: string,
	keys: string[],
	appName: string,
	to: string,
) => {
	const wanted = new Set(keys);
	const pattern = new RegExp(
		`(^|[^A-Za-z0-9_.-])${escapeRegExp(appName)}(:\\d+)?(?![A-Za-z0-9_-])`,
		"g",
	);
	return env
		.split("\n")
		.map((line) => {
			const eq = line.indexOf("=");
			if (eq <= 0) return line;
			const key = line
				.slice(0, eq)
				.replace(/^\s*export\s+/, "")
				.trim();
			if (!wanted.has(key)) return line;
			return (
				line.slice(0, eq + 1) +
				line
					.slice(eq + 1)
					.replace(pattern, (_m, lead: string) => `${lead}${to}`)
			);
		})
		.join("\n");
};

export type AutoscaleSettings = {
	minReplicas: number;
	maxReplicas: number;
	cpuTarget: number | null;
	memoryTarget: number | null;
	cooldownSeconds: number;
};

export type AutoscaleInput = AutoscaleSettings & {
	current: number;
	cpu: number | null;
	memory: number | null;
	lastScaledAt: Date | null;
	now: Date;
};

export type AutoscaleResult = {
	action: "up" | "down" | "hold";
	to: number;
	reason: string;
};

/** Scale down only once load sits this far under the target, so it doesn't flap. */
export const SCALE_DOWN_BAND = 0.6;

const ratio = (value: number | null, target: number | null) =>
	value === null || !target ? null : value / target;

export const decideScale = (input: AutoscaleInput): AutoscaleResult => {
	const min = Math.max(1, input.minReplicas);
	const max = Math.max(min, input.maxReplicas);
	const current = Math.max(0, input.current);
	if (current < min) {
		return { action: "up", to: min, reason: `Below the minimum of ${min}` };
	}
	if (current > max) {
		return { action: "down", to: max, reason: `Above the maximum of ${max}` };
	}
	const ratios = [
		ratio(input.cpu, input.cpuTarget),
		ratio(input.memory, input.memoryTarget),
	].filter((value): value is number => value !== null);
	if (ratios.length === 0) {
		return { action: "hold", to: current, reason: "No metrics yet" };
	}
	const peak = Math.max(...ratios);
	const cooling =
		input.lastScaledAt !== null &&
		input.now.getTime() - input.lastScaledAt.getTime() <
			input.cooldownSeconds * 1000;
	const load = describeLoad(input);
	if (peak > 1) {
		if (current >= max) {
			return { action: "hold", to: current, reason: `At the maximum, ${load}` };
		}
		if (cooling) {
			return { action: "hold", to: current, reason: `Cooling down, ${load}` };
		}
		const wanted = Math.min(
			max,
			Math.max(current + 1, Math.ceil(current * peak)),
		);
		return { action: "up", to: wanted, reason: `Over target, ${load}` };
	}
	if (peak < SCALE_DOWN_BAND && current > min) {
		if (cooling) {
			return { action: "hold", to: current, reason: `Cooling down, ${load}` };
		}
		return { action: "down", to: current - 1, reason: `Under target, ${load}` };
	}
	return { action: "hold", to: current, reason: `Within target, ${load}` };
};

const describeLoad = (input: AutoscaleInput) => {
	const parts: string[] = [];
	if (input.cpu !== null && input.cpuTarget)
		parts.push(`CPU ${Math.round(input.cpu)}% of ${input.cpuTarget}%`);
	if (input.memory !== null && input.memoryTarget)
		parts.push(`memory ${Math.round(input.memory)}% of ${input.memoryTarget}%`);
	return parts.join(", ");
};

/** Average CPU and memory over an app's running tasks, from `docker stats` rows. */
export const averageTaskLoad = (
	appName: string,
	stats: { Name?: string; CPUPerc?: string; MemPerc?: string }[],
) => {
	const prefix = `${appName}.`;
	const rows = stats.filter((row) => row.Name?.startsWith(prefix));
	if (rows.length === 0) return { tasks: 0, cpu: null, memory: null };
	const parse = (value?: string) => {
		const number = Number.parseFloat((value ?? "").replace("%", ""));
		return Number.isFinite(number) ? number : 0;
	};
	const sum = (pick: (row: (typeof rows)[number]) => number) =>
		rows.reduce((total, row) => total + pick(row), 0);
	return {
		tasks: rows.length,
		cpu: sum((row) => parse(row.CPUPerc)) / rows.length,
		memory: sum((row) => parse(row.MemPerc)) / rows.length,
	};
};
