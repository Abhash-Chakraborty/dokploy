import { and, eq } from "drizzle-orm";
import { db } from "../../../db";
import { abhashDatabasePool, server } from "../../../db/schema";
import { execAsyncRemote } from "../../../utils/process/execAsync";
import { getServicesByServerId } from "../../server";
import { getSetting, setSetting } from "../flags";
import { type PoolCandidate, pickPoolServer } from "./logic";

const PROBE_KEY = "dbpool.probe";
const PROBE_FRESH_MS = 30 * 60_000;
const DATABASE_TYPES = new Set([
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
	"libsql",
]);

export type ServerProbe = {
	at: string;
	diskFreeBytes: number | null;
	diskTotalBytes: number | null;
	memoryFreeBytes: number | null;
	memoryTotalBytes: number | null;
	/** Open connections per Postgres service, keyed by its Swarm service name. */
	connections: Record<string, number>;
	error?: string;
};

/**
 * One SSH round per server: disk under Docker's data root, memory from the
 * kernel, and a connection count from each running Postgres container. The
 * Postgres part uses the container's own env, so no password leaves it.
 */
export const PROBE_COMMAND = [
	`root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)`,
	// POSIX -P -k output, because BusyBox df (Alpine hosts) has no --output.
	`df -Pk "$root" 2>/dev/null | tail -1 | awk '{printf "disk %.0f %.0f\\n", $4 * 1024, $2 * 1024}'`,
	`awk '/^MemTotal:/ {t=$2*1024} /^MemAvailable:/ {a=$2*1024} END {print "mem", a, t}' /proc/meminfo`,
	`docker ps --filter label=com.docker.swarm.service.name --format '{{.ID}} {{.Image}} {{.Label "com.docker.swarm.service.name"}}' | while read id image name; do case "$image" in *postgres*|*postgis*|*timescale*) n=$(docker exec "$id" sh -c 'psql -U "$POSTGRES_USER" -d "\${POSTGRES_DB:-$POSTGRES_USER}" -tAc "select count(*) from pg_stat_activity where backend_type = '"'"'client backend'"'"'"' 2>/dev/null | tr -d ' '); [ -n "$n" ] && echo "pg $name $n";; esac; done`,
].join("; ");

export const parseProbe = (stdout: string): Omit<ServerProbe, "at"> => {
	const probe: Omit<ServerProbe, "at"> = {
		diskFreeBytes: null,
		diskTotalBytes: null,
		memoryFreeBytes: null,
		memoryTotalBytes: null,
		connections: {},
	};
	const num = (value?: string) => {
		const n = Number(value);
		return Number.isFinite(n) && value !== "" ? n : null;
	};
	for (const line of stdout.split("\n")) {
		const [kind, a, b] = line.trim().split(/\s+/);
		if (kind === "disk") {
			probe.diskFreeBytes = num(a);
			probe.diskTotalBytes = num(b);
		} else if (kind === "mem") {
			probe.memoryFreeBytes = num(a);
			probe.memoryTotalBytes = num(b);
		} else if (kind === "pg" && a) {
			const count = num(b);
			if (count !== null) probe.connections[a] = count;
		}
	}
	return probe;
};

const loadProbes = () => getSetting<Record<string, ServerProbe>>(PROBE_KEY, {});

export const probeServers = async (serverIds: string[]) => {
	const saved = { ...(await loadProbes()) };
	await Promise.all(
		serverIds.map(async (serverId) => {
			try {
				const { stdout } = await execAsyncRemote(serverId, PROBE_COMMAND);
				saved[serverId] = {
					at: new Date().toISOString(),
					...parseProbe(stdout),
				};
			} catch (error) {
				saved[serverId] = {
					at: new Date().toISOString(),
					diskFreeBytes: null,
					diskTotalBytes: null,
					memoryFreeBytes: null,
					memoryTotalBytes: null,
					connections: {},
					error: error instanceof Error ? error.message : String(error),
				};
			}
		}),
	);
	await setSetting(PROBE_KEY, saved);
	return saved;
};

export const listPoolServerIds = async (organizationId: string) =>
	(
		await db.query.abhashDatabasePool.findMany({
			where: eq(abhashDatabasePool.organizationId, organizationId),
			columns: { serverId: true },
		})
	).map((row) => row.serverId);

export const setPoolMember = async (
	organizationId: string,
	serverId: string,
	inPool: boolean,
) => {
	if (inPool) {
		await db
			.insert(abhashDatabasePool)
			.values({ serverId, organizationId })
			.onConflictDoNothing();
	} else {
		await db
			.delete(abhashDatabasePool)
			.where(
				and(
					eq(abhashDatabasePool.serverId, serverId),
					eq(abhashDatabasePool.organizationId, organizationId),
				),
			);
	}
};

export type PoolServer = PoolCandidate & {
	serverType: string;
	inPool: boolean;
	probe: ServerProbe | null;
	databaseList: {
		type: string;
		id: string;
		name: string;
		projectName: string;
	}[];
};

/** Every deploy-capable server of the organization, with what runs on it. */
export const describeServers = async (
	organizationId: string,
	options: { accessible?: Set<string>; fresh?: boolean } = {},
): Promise<PoolServer[]> => {
	const rows = await db.query.server.findMany({
		where: eq(server.organizationId, organizationId),
		columns: {
			serverId: true,
			name: true,
			serverStatus: true,
			serverType: true,
		},
	});
	const visible = rows.filter(
		(row) =>
			row.serverType !== "build" &&
			(!options.accessible || options.accessible.has(row.serverId)),
	);
	const pool = new Set(await listPoolServerIds(organizationId));
	let probes = await loadProbes();
	if (options.fresh) {
		probes = await probeServers(
			visible
				.filter((row) => row.serverStatus === "active")
				.map((row) => row.serverId),
		);
	}
	return Promise.all(
		visible.map(async (row) => {
			const services = await getServicesByServerId(row.serverId);
			const databaseList = services
				.filter((service) => DATABASE_TYPES.has(service.type))
				.map((service) => ({
					type: service.type,
					id: service.id,
					name: service.name,
					projectName: service.projectName,
				}));
			const probe = probes[row.serverId] ?? null;
			return {
				serverId: row.serverId,
				name: row.name,
				serverType: row.serverType,
				active: row.serverStatus === "active",
				inPool: pool.has(row.serverId),
				databases: databaseList.length,
				databaseList,
				probe,
				diskFreeBytes: probe?.diskFreeBytes ?? null,
				diskTotalBytes: probe?.diskTotalBytes ?? null,
				memoryFreeBytes: probe?.memoryFreeBytes ?? null,
				memoryTotalBytes: probe?.memoryTotalBytes ?? null,
			};
		}),
	);
};

/**
 * Where a new database lands when the request names no server: the pool
 * member with the most room, measured now if the last reading is stale.
 */
export const placeInPool = async (
	organizationId: string,
	accessible: Set<string>,
) => {
	const poolIds = (await listPoolServerIds(organizationId)).filter((id) =>
		accessible.has(id),
	);
	if (poolIds.length === 0) return null;
	const probes = await loadProbes();
	const stale = poolIds.filter((id) => {
		const at = probes[id]?.at;
		return !at || Date.now() - new Date(at).getTime() > PROBE_FRESH_MS;
	});
	if (stale.length > 0) await probeServers(stale).catch(() => null);
	const servers = await describeServers(organizationId, { accessible });
	const members = servers.filter((row) => poolIds.includes(row.serverId));
	const { best, scored } = pickPoolServer(members);
	return { best, scored };
};
