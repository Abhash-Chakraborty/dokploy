import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { quote } from "shell-quote";
import { db } from "../../../db";
import {
	abhashDatabaseReplica,
	type DatabaseReplicaEngine,
} from "../../../db/schema";
import { getRemoteDocker } from "../../../utils/servers/remote-docker";
import { findPostgresById } from "../../postgres";
import { findRedisById } from "../../redis";
import { findServerById } from "../../server";
import { getWebServerSettings } from "../../web-server-settings";
import { containerOf, psqlCommand, runOn } from "./move";

const q = (value: string) => quote([value]);

type ReplicaRow = typeof abhashDatabaseReplica.$inferSelect;

const loadPrimary = async (
	engine: DatabaseReplicaEngine,
	primaryId: string,
) => {
	if (engine === "postgres") {
		const pg = await findPostgresById(primaryId);
		return {
			name: pg.name,
			appName: pg.appName,
			serverId: pg.serverId ?? null,
			image: pg.dockerImage,
			externalPort: pg.externalPort,
			password: pg.databasePassword,
			user: pg.databaseUser,
			database: pg.databaseName,
			internalPort: 5432,
			mountPath:
				pg.mounts.find((mount) => mount.type === "volume")?.mountPath ??
				"/var/lib/postgresql/data",
			organizationId: pg.environment.project.organizationId,
		};
	}
	const redis = await findRedisById(primaryId);
	return {
		name: redis.name,
		appName: redis.appName,
		serverId: redis.serverId ?? null,
		image: redis.dockerImage,
		externalPort: redis.externalPort,
		password: redis.databasePassword,
		user: "default",
		database: "",
		internalPort: 6379,
		mountPath:
			redis.mounts.find((mount) => mount.type === "volume")?.mountPath ??
			"/data",
		organizationId: redis.environment.project.organizationId,
	};
};

/**
 * On the same server the replica reaches the primary over Dokploy's overlay
 * network by its app name. Across servers it needs the primary's published
 * port on the server's address, which is the mesh address when the server
 * was added by it.
 */
export const primaryAddress = async (
	primary: {
		serverId: string | null;
		appName: string;
		internalPort: number;
		externalPort: number | null;
	},
	replicaServerId: string | null,
) => {
	if ((primary.serverId ?? null) === (replicaServerId ?? null)) {
		return { host: primary.appName, port: primary.internalPort };
	}
	if (!primary.externalPort) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message:
				"Give the database an external port first: a replica on another server connects through it",
		});
	}
	const host = primary.serverId
		? (await findServerById(primary.serverId)).ipAddress
		: (await getWebServerSettings())?.serverIp;
	if (!host) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "The primary's server has no address Dokploy knows of",
		});
	}
	return { host, port: primary.externalPort };
};

/** Lets the primary's own user open replication connections from other hosts. */
const PREPARE_PRIMARY = `f="$PGDATA/pg_hba.conf"; grep -Eq '^host[[:space:]]+replication[[:space:]]+all[[:space:]]+all' "$f" || { m=$(awk '$1=="host" && $2=="all" && $3=="all" && $4=="all" {print $5; exit}' "$f"); echo "host replication all all \${m:-scram-sha-256}" >> "$f"; }`;

const POSTGRES_REPLICA_SCRIPT = `if [ ! -s "$PGDATA/PG_VERSION" ]; then mkdir -p "$PGDATA" && PGPASSWORD="$POSTGRES_PASSWORD" pg_basebackup -h "$PRIMARY_HOST" -p "$PRIMARY_PORT" -U "$POSTGRES_USER" -D "$PGDATA" -R -X stream && chown -R postgres:postgres "$PGDATA" && chmod 700 "$PGDATA" || exit 1; fi; exec docker-entrypoint.sh postgres`;

const redisArgs = (replicaOf: boolean) =>
	`redis-server --requirepass "$REDIS_PASSWORD" --masterauth "$REDIS_PASSWORD"${replicaOf ? ' --replicaof "$PRIMARY_HOST" "$PRIMARY_PORT"' : ""}`;

export const createReplica = async (input: {
	organizationId: string;
	engine: DatabaseReplicaEngine;
	primaryId: string;
	serverId: string | null;
}) => {
	const primary = await loadPrimary(input.engine, input.primaryId);
	if (primary.organizationId !== input.organizationId) {
		throw new TRPCError({ code: "NOT_FOUND", message: "Database not found" });
	}
	const address = await primaryAddress(primary, input.serverId);
	if (input.engine === "postgres") {
		const container = await containerOf(primary.serverId, primary.appName);
		if (!container) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: `${primary.name} isn't running, so it can't be copied`,
			});
		}
		await runOn(
			primary.serverId,
			`docker exec ${q(container)} sh -c ${q(PREPARE_PRIMARY)}`,
		);
		await runOn(
			primary.serverId,
			psqlCommand(container, "select pg_reload_conf()"),
		);
	}
	const suffix = nanoid(6)
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "x");
	const appName = `${primary.appName}-replica-${suffix}`;
	const volumeName = `${appName}-data`;
	const env =
		input.engine === "postgres"
			? [
					`POSTGRES_USER=${primary.user}`,
					`POSTGRES_PASSWORD=${primary.password}`,
					`POSTGRES_DB=${primary.database}`,
				]
			: [`REDIS_PASSWORD=${primary.password}`];
	env.push(`PRIMARY_HOST=${address.host}`, `PRIMARY_PORT=${address.port}`);
	const docker = await getRemoteDocker(input.serverId);
	await docker.createService({
		Name: appName,
		Labels: { "dokploy.replica-of": primary.appName },
		TaskTemplate: {
			ContainerSpec: {
				Image: primary.image,
				Env: env,
				Command: ["/bin/sh"],
				Args: [
					"-c",
					input.engine === "postgres"
						? POSTGRES_REPLICA_SCRIPT
						: redisArgs(true),
				],
				Mounts: [
					{ Type: "volume", Source: volumeName, Target: primary.mountPath },
				],
				Labels: { "dokploy.replica-of": primary.appName },
			},
			Networks: [{ Target: "dokploy-network" }],
			RestartPolicy: { Condition: "on-failure", MaxAttempts: 5 },
		},
		Mode: { Replicated: { Replicas: 1 } },
	});
	const [row] = await db
		.insert(abhashDatabaseReplica)
		.values({
			organizationId: input.organizationId,
			engine: input.engine,
			primaryId: input.primaryId,
			serverId: input.serverId,
			appName,
			volumeName,
		})
		.returning();
	return row as ReplicaRow;
};

export type ReplicaHealth = {
	state: "starting" | "streaming" | "broken" | "promoted" | "unreachable";
	lagSeconds: number | null;
	detail: string;
};

export const parseRedisReplication = (info: string): ReplicaHealth => {
	const fields = new Map(
		info
			.split(/\r?\n/)
			.map((line) => line.split(":"))
			.filter((parts) => parts.length >= 2)
			.map(([key, ...rest]) => [key?.trim() ?? "", rest.join(":").trim()]),
	);
	if (fields.get("role") === "master") {
		return { state: "promoted", lagSeconds: null, detail: "Accepts writes" };
	}
	if (fields.get("master_link_status") !== "up") {
		return {
			state:
				fields.get("master_sync_in_progress") === "1" ? "starting" : "broken",
			lagSeconds: null,
			detail:
				fields.get("master_sync_in_progress") === "1"
					? "First sync in progress"
					: "Not connected to the primary",
		};
	}
	const io = Number(fields.get("master_last_io_seconds_ago"));
	return {
		state: "streaming",
		lagSeconds: Number.isFinite(io) ? io : null,
		detail: "Connected to the primary",
	};
};

export const parsePostgresLag = (out: string): ReplicaHealth => {
	const value = Number(out.trim());
	if (out.trim() === "" || !Number.isFinite(value)) {
		return {
			state: "starting",
			lagSeconds: null,
			detail: "Copying the primary",
		};
	}
	if (value < 0) {
		return { state: "promoted", lagSeconds: null, detail: "Accepts writes" };
	}
	return {
		state: "streaming",
		lagSeconds: value,
		detail: "Streaming from the primary",
	};
};

const LAG_SQL =
	"select case when not pg_is_in_recovery() then -1 when pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn() then 0 else coalesce(extract(epoch from now() - pg_last_xact_replay_timestamp())::int, 0) end";

export const replicaHealth = async (
	replica: ReplicaRow,
): Promise<ReplicaHealth> => {
	const serverId = replica.serverId ?? null;
	const container = await containerOf(serverId, replica.appName).catch(
		() => null,
	);
	if (!container) {
		return {
			state: replica.status === "promoted" ? "promoted" : "unreachable",
			lagSeconds: null,
			detail: "No running container",
		};
	}
	try {
		if (replica.engine === "postgres") {
			const { stdout } = await runOn(serverId, psqlCommand(container, LAG_SQL));
			return parsePostgresLag(stdout);
		}
		const { stdout } = await runOn(
			serverId,
			`docker exec ${q(container)} sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning info replication'`,
		);
		return parseRedisReplication(stdout);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return {
			state: /starting up|not yet accepting|recovery/i.test(message)
				? "starting"
				: "broken",
			lagSeconds: null,
			detail: message.split("\n")[0] ?? "Could not read its state",
		};
	}
};

export const listReplicas = async (
	organizationId: string,
	primaryId: string,
) => {
	const rows = await db.query.abhashDatabaseReplica.findMany({
		where: and(
			eq(abhashDatabaseReplica.organizationId, organizationId),
			eq(abhashDatabaseReplica.primaryId, primaryId),
		),
	});
	return Promise.all(
		rows.map(async (row) => {
			const health = await replicaHealth(row);
			const status =
				health.state === "streaming"
					? "streaming"
					: health.state === "promoted"
						? "promoted"
						: row.status;
			if (status !== row.status) {
				await db
					.update(abhashDatabaseReplica)
					.set({ status })
					.where(eq(abhashDatabaseReplica.id, row.id));
			}
			const serverName = row.serverId
				? ((await findServerById(row.serverId).catch(() => null))?.name ??
					"Removed server")
				: "Dokploy server";
			return { ...row, status, serverName, health };
		}),
	);
};

export const findReplica = async (organizationId: string, id: string) => {
	const row = await db.query.abhashDatabaseReplica.findFirst({
		where: and(
			eq(abhashDatabaseReplica.id, id),
			eq(abhashDatabaseReplica.organizationId, organizationId),
		),
	});
	if (!row)
		throw new TRPCError({ code: "NOT_FOUND", message: "Replica not found" });
	return row;
};

/**
 * Promoting stops replication for good: the replica becomes a separate
 * database that accepts writes. The original keeps running; apps move only
 * when someone points them at the new one.
 */
export const promoteReplica = async (replica: ReplicaRow) => {
	const serverId = replica.serverId ?? null;
	const container = await containerOf(serverId, replica.appName);
	if (!container) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "The replica isn't running",
		});
	}
	if (replica.engine === "postgres") {
		await runOn(serverId, psqlCommand(container, "select pg_promote()"));
	} else {
		await runOn(
			serverId,
			`docker exec ${q(container)} sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning replicaof no one && redis-cli -a "$REDIS_PASSWORD" --no-auth-warning save'`,
		);
		const docker = await getRemoteDocker(serverId);
		const service = docker.getService(replica.appName);
		const info = await service.inspect();
		const spec = info.Spec;
		spec.TaskTemplate.ContainerSpec.Args = ["-c", redisArgs(false)];
		await service.update({ version: Number(info.Version.Index), ...spec });
	}
	await db
		.update(abhashDatabaseReplica)
		.set({ status: "promoted", promotedAt: new Date() })
		.where(eq(abhashDatabaseReplica.id, replica.id));
};

export const removeReplica = async (replica: ReplicaRow) => {
	await runOn(
		replica.serverId ?? null,
		`docker service rm ${q(replica.appName)} >/dev/null 2>&1 || true`,
	);
	await db
		.delete(abhashDatabaseReplica)
		.where(eq(abhashDatabaseReplica.id, replica.id));
};
