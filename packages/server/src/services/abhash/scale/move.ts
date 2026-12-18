import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray } from "drizzle-orm";
import { quote } from "shell-quote";
import { db } from "../../../db";
import {
	abhashDatabaseMove,
	applications,
	compose,
	type DatabaseMoveStep,
	network,
	postgres,
} from "../../../db/schema";
import { buildPostgres } from "../../../utils/databases/postgres";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { pipeBetweenServers } from "../../../utils/process/remoteStream";
import { deployApplication } from "../../application";
import { deployCompose } from "../../compose";
import { findPostgresById } from "../../postgres";
import { findServerById } from "../../server";
import { transferService } from "../../transfer";
import { getWebServerSettings } from "../../web-server-settings";
import {
	type FollowChange,
	type MoveEngine,
	planAppsFollow,
	planDatabaseMove,
	rewriteEnv,
	type ServiceEnv,
} from "./logic";

const q = (value: string) => quote([value]);

export const runOn = async (serverId: string | null, command: string) =>
	serverId ? execAsyncRemote(serverId, command) : execAsync(command);

const errorMessage = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const containerOf = async (serverId: string | null, appName: string) => {
	const { stdout } = await runOn(
		serverId,
		`docker ps -q --filter ${q(`label=com.docker.swarm.service.name=${appName}`)} | head -1`,
	);
	return stdout.trim() || null;
};

/** Runs SQL inside the container with its own credentials; the SQL travels as an argument. */
export const psqlCommand = (
	container: string,
	sql: string,
	database?: string,
) =>
	`docker exec ${q(container)} sh -c ${q(`psql -U "$POSTGRES_USER" -d "${database ? "$2" : "${POSTGRES_DB:-$POSTGRES_USER}"}" -v ON_ERROR_STOP=1 -tAc "$1"`)} sh ${q(sql)}${database ? ` ${q(database)}` : ""}`;

const psql = async (
	serverId: string | null,
	container: string,
	sql: string,
	database?: string,
) =>
	(await runOn(serverId, psqlCommand(container, sql, database))).stdout.trim();

const sameSwarm = async (targetServerId: string | null, appName: string) => {
	const { stdout } = await runOn(
		targetServerId,
		`docker service inspect ${q(appName)} >/dev/null 2>&1 && echo yes || echo no`,
	).catch(() => ({ stdout: "no" }));
	return stdout.trim() === "yes";
};

const databaseSize = async (serverId: string | null, appName: string) => {
	const container = await containerOf(serverId, appName);
	if (!container) return null;
	const out = await psql(
		serverId,
		container,
		"select coalesce(sum(pg_database_size(datname)), 0) from pg_database where not datistemplate",
	).catch(() => "");
	const size = Number(out);
	return Number.isFinite(size) && out !== "" ? size : null;
};

const userDatabases = async (serverId: string | null, container: string) =>
	(
		await psql(
			serverId,
			container,
			"select datname from pg_database where not datistemplate and datname <> 'postgres' order by datname",
		)
	)
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);

export const previewDatabaseMove = async (input: {
	engine: MoveEngine;
	databaseId: string;
	targetServerId: string | null;
}) => {
	if (input.engine !== "postgres") {
		return {
			...planDatabaseMove({ engine: input.engine, sameSwarm: false }),
			sizeBytes: null,
		};
	}
	const pg = await findPostgresById(input.databaseId);
	const hostMounts = pg.mounts.some((mount) => mount.type !== "volume");
	const swarm = await sameSwarm(input.targetServerId, pg.appName);
	const sizeBytes = await databaseSize(pg.serverId ?? null, pg.appName).catch(
		() => null,
	);
	const plan = planDatabaseMove({
		engine: "postgres",
		sameSwarm: swarm || hostMounts,
		sizeBytes,
	});
	if (hostMounts) {
		plan.warnings.unshift(
			"This database has file or bind mounts, which only the stop-and-copy move carries over.",
		);
	}
	return { ...plan, sizeBytes };
};

type MoveRow = typeof abhashDatabaseMove.$inferSelect;

const saveSteps = async (
	id: string,
	steps: DatabaseMoveStep[],
	extra: Partial<MoveRow> = {},
) => {
	await db
		.update(abhashDatabaseMove)
		.set({ steps: steps.map((step) => ({ ...step })), ...extra })
		.where(eq(abhashDatabaseMove.id, id));
};

/**
 * Keeps step timing in one place: each step records how long it took, and
 * a failed step keeps its message so the page can say where it stopped.
 */
const stepper = (id: string, labels: string[]) => {
	const steps: DatabaseMoveStep[] = labels.map((label) => ({
		label,
		status: "waiting",
	}));
	return {
		steps,
		run: async <T>(index: number, work: () => Promise<T>) => {
			const step = steps[index] as DatabaseMoveStep;
			step.status = "running";
			await saveSteps(id, steps);
			const started = Date.now();
			try {
				const result = await work();
				step.status = "done";
				step.ms = Date.now() - started;
				await saveSteps(id, steps);
				return result;
			} catch (error) {
				step.status = "failed";
				step.ms = Date.now() - started;
				step.message = errorMessage(error);
				await saveSteps(id, steps);
				throw error;
			}
		},
	};
};

const waitForPostgres = async (serverId: string | null, appName: string) => {
	const deadline = Date.now() + 180_000;
	while (Date.now() < deadline) {
		const container = await containerOf(serverId, appName).catch(() => null);
		if (container) {
			const ready = await runOn(
				serverId,
				`docker exec ${q(container)} sh -c 'pg_isready -U "$POSTGRES_USER" >/dev/null && echo ready'`,
			).catch(() => ({ stdout: "" }));
			if (ready.stdout.includes("ready")) return container;
		}
		await sleep(2_000);
	}
	throw new Error("The new copy did not accept connections within 3 minutes");
};

const copyRoles = (
	source: { serverId: string | null; container: string },
	target: { serverId: string | null; container: string },
) =>
	pipeBetweenServers({
		source: {
			serverId: source.serverId,
			command: `docker exec ${q(source.container)} sh -c 'pg_dumpall -U "$POSTGRES_USER" --roles-only'`,
		},
		// Existing roles (the main user) fail to create again; psql carries on.
		target: {
			serverId: target.serverId,
			command: `docker exec -i ${q(target.container)} sh -c 'psql -U "$POSTGRES_USER" -d postgres -q >/dev/null 2>&1; true'`,
		},
	});

const copyDatabase = (
	name: string,
	source: { serverId: string | null; container: string },
	target: { serverId: string | null; container: string },
) =>
	pipeBetweenServers({
		source: {
			serverId: source.serverId,
			command: `docker exec ${q(source.container)} sh -c 'pg_dump -U "$POSTGRES_USER" -Fc -d "$1"' sh ${q(name)}`,
		},
		target: {
			serverId: target.serverId,
			command: `docker exec -i ${q(target.container)} sh -c 'createdb -U "$POSTGRES_USER" "$1" 2>/dev/null; pg_restore -U "$POSTGRES_USER" --clean --if-exists --single-transaction --exit-on-error -d "$1"' sh ${q(name)}`,
		},
	});

const setReadOnly = async (
	serverId: string | null,
	container: string,
	databases: string[],
	on: boolean,
) => {
	for (const name of databases) {
		const ident = `"${name.replace(/"/g, '""')}"`;
		await psql(
			serverId,
			container,
			on
				? `ALTER DATABASE ${ident} SET default_transaction_read_only = on`
				: `ALTER DATABASE ${ident} RESET default_transaction_read_only`,
		);
	}
	if (on) {
		await psql(
			serverId,
			container,
			"select count(pg_terminate_backend(pid)) from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()",
		);
	}
};

const networksOn = async (
	networkIds: string[] | null | undefined,
	serverId: string | null,
) => {
	if (!networkIds || networkIds.length === 0) return [] as string[];
	const rows = await db.query.network.findMany({
		where: inArray(network.networkId, networkIds),
		columns: { networkId: true, serverId: true },
	});
	return rows
		.filter((row) => (row.serverId ?? null) === serverId)
		.map((row) => row.networkId);
};

const POSTGRES_STEPS = [
	"Start an empty copy on the new server",
	"Copy while the old one keeps running",
	"Freeze writes",
	"Final copy",
	"Switch to the new server",
	"Remove the old service (its volume stays)",
];

const movePostgres = async (
	move: MoveRow,
	targetName: string,
	sourceName: string,
) => {
	const pg = await findPostgresById(move.databaseId);
	const sourceServerId = pg.serverId ?? null;
	const targetServerId = move.toServerId ?? null;
	const { steps, run } = stepper(move.id, POSTGRES_STEPS);
	const targetNetworks = await networksOn(pg.networkIds, targetServerId);
	const sourceContainer = await containerOf(sourceServerId, pg.appName);
	if (!sourceContainer) {
		throw new Error(`${pg.name} is not running on ${sourceName}`);
	}
	const source = { serverId: sourceServerId, container: sourceContainer };
	let frozenAt: number | null = null;
	let databases: string[] = [];
	let started = false;
	try {
		const targetContainer = await run(0, async () => {
			await buildPostgres({
				...pg,
				serverId: targetServerId,
				networkIds: targetNetworks,
			});
			started = true;
			return waitForPostgres(targetServerId, pg.appName);
		});
		const target = { serverId: targetServerId, container: targetContainer };
		await run(1, async () => {
			databases = await userDatabases(source.serverId, source.container);
			await copyRoles(source, target);
			for (const name of databases) await copyDatabase(name, source, target);
		});
		await run(2, async () => {
			frozenAt = Date.now();
			await setReadOnly(source.serverId, source.container, databases, true);
		});
		await run(3, async () => {
			await copyRoles(source, target);
			for (const name of databases) await copyDatabase(name, source, target);
		});
		await run(4, async () => {
			await db
				.update(postgres)
				.set({ serverId: targetServerId, networkIds: targetNetworks })
				.where(eq(postgres.postgresId, pg.postgresId));
			await runOn(
				sourceServerId,
				`docker service scale ${q(pg.appName)}=0 >/dev/null 2>&1 || true`,
			);
		});
		const downtimeMs = frozenAt === null ? null : Date.now() - frozenAt;
		await saveSteps(move.id, steps, { downtimeMs });
		await run(5, async () => {
			await runOn(
				sourceServerId,
				`docker service rm ${q(pg.appName)} >/dev/null 2>&1 || true`,
			);
		});
		return downtimeMs;
	} catch (error) {
		const switched = steps[4]?.status === "done";
		if (!switched) {
			if (frozenAt !== null) {
				await setReadOnly(
					sourceServerId,
					sourceContainer,
					databases,
					false,
				).catch(() => null);
			}
			if (started) {
				await runOn(
					targetServerId,
					`docker service rm ${q(pg.appName)} >/dev/null 2>&1 || true`,
				).catch(() => null);
			}
			throw new Error(
				`${errorMessage(error)}. ${pg.name} keeps running on ${sourceName}${started ? `; the copy on ${targetName} was removed and its volume kept` : ""}.`,
			);
		}
		throw error;
	}
};

export const startDatabaseMove = async (input: {
	organizationId: string;
	engine: MoveEngine;
	databaseId: string;
	sourceServerId: string | null;
	targetServerId: string | null;
}) => {
	const running = await db.query.abhashDatabaseMove.findFirst({
		where: and(
			eq(abhashDatabaseMove.databaseId, input.databaseId),
			eq(abhashDatabaseMove.status, "running"),
		),
	});
	if (running) {
		throw new TRPCError({
			code: "CONFLICT",
			message: "This database is already being moved",
		});
	}
	const target = input.targetServerId
		? await findServerById(input.targetServerId)
		: null;
	if (
		target &&
		(target.serverStatus !== "active" || target.serverType === "build")
	) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "The target server is not available for deployments",
		});
	}
	const preview = await previewDatabaseMove(input);
	const [row] = await db
		.insert(abhashDatabaseMove)
		.values({
			organizationId: input.organizationId,
			engine: input.engine,
			databaseId: input.databaseId,
			fromServerId: input.sourceServerId,
			toServerId: input.targetServerId,
			method: preview.method,
		})
		.returning();
	const move = row as MoveRow;
	const sourceName = input.sourceServerId
		? (await findServerById(input.sourceServerId)).name
		: "Dokploy server";
	const targetName = target?.name ?? "Dokploy server";

	void (async () => {
		try {
			let downtimeMs: number | null;
			if (move.method === "dump-freeze") {
				downtimeMs = await movePostgres(move, targetName, sourceName);
			} else {
				const { steps, run } = stepper(move.id, [
					"Stop, copy the volumes and start on the new server",
				]);
				const started = Date.now();
				await run(0, () =>
					transferService(
						{
							serviceType: input.engine,
							serviceId: input.databaseId,
							targetServerId: input.targetServerId,
							removeSourceData: false,
							organizationId: input.organizationId,
						},
						() => {},
					),
				);
				downtimeMs = Date.now() - started;
				await saveSteps(move.id, steps);
			}
			await db
				.update(abhashDatabaseMove)
				.set({ status: "done", downtimeMs, finishedAt: new Date() })
				.where(eq(abhashDatabaseMove.id, move.id));
		} catch (error) {
			await db
				.update(abhashDatabaseMove)
				.set({
					status: "failed",
					error: errorMessage(error),
					finishedAt: new Date(),
				})
				.where(eq(abhashDatabaseMove.id, move.id));
		}
	})();
	return { moveId: move.id, method: move.method };
};

export const latestDatabaseMove = (
	databaseId: string,
	organizationId: string,
) =>
	db.query.abhashDatabaseMove.findFirst({
		where: and(
			eq(abhashDatabaseMove.databaseId, databaseId),
			eq(abhashDatabaseMove.organizationId, organizationId),
		),
		orderBy: desc(abhashDatabaseMove.startedAt),
	});

const ENGINE_PORTS: Record<MoveEngine, number> = {
	postgres: 5432,
	mysql: 3306,
	mariadb: 3306,
	mongo: 27017,
	redis: 6379,
	libsql: 8080,
};

export const organizationServices = async (organizationId: string) => {
	const apps = await db.query.applications.findMany({
		columns: { applicationId: true, name: true, serverId: true, env: true },
		with: {
			environment: { with: { project: { columns: { organizationId: true } } } },
		},
	});
	const stacks = await db.query.compose.findMany({
		columns: { composeId: true, name: true, serverId: true, env: true },
		with: {
			environment: { with: { project: { columns: { organizationId: true } } } },
		},
	});
	const services: ServiceEnv[] = [
		...apps
			.filter(
				(app) => app.environment.project.organizationId === organizationId,
			)
			.map((app) => ({
				serviceType: "application" as const,
				serviceId: app.applicationId,
				name: app.name,
				serverId: app.serverId ?? null,
				env: app.env,
			})),
		...stacks
			.filter(
				(stack) => stack.environment.project.organizationId === organizationId,
			)
			.map((stack) => ({
				serviceType: "compose" as const,
				serviceId: stack.composeId,
				name: stack.name,
				serverId: stack.serverId ?? null,
				env: stack.env,
			})),
	];
	return services;
};

const serverAddress = async (serverId: string | null) => {
	if (serverId) return (await findServerById(serverId)).ipAddress;
	return (await getWebServerSettings())?.serverIp ?? null;
};

/** Services whose env names this database, and what each would change to. */
export const planFollow = async (input: {
	organizationId: string;
	engine: MoveEngine;
	appName: string;
	databaseServerId: string | null;
	externalPort: number | null;
}): Promise<FollowChange[]> =>
	planAppsFollow({
		database: {
			appName: input.appName,
			port: ENGINE_PORTS[input.engine],
			databaseServerId: input.databaseServerId,
		},
		targetServerId: input.databaseServerId,
		targetAddress: await serverAddress(input.databaseServerId),
		externalPort: input.externalPort,
		services: await organizationServices(input.organizationId),
	});

/**
 * Rewrites the env of the picked services and redeploys them one at a time
 * in the background. Only services the plan still lists are touched.
 */
export const applyFollow = async (
	plan: FollowChange[],
	picked: { serviceType: "application" | "compose"; serviceId: string }[],
	appName: string,
) => {
	const wanted = new Set(picked.map((p) => `${p.serviceType}:${p.serviceId}`));
	const chosen = plan.filter((change) =>
		wanted.has(`${change.serviceType}:${change.serviceId}`),
	);
	const blocked = chosen.filter((change) => change.to === null);
	if (blocked.length > 0) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `${blocked.map((c) => c.name).join(", ")} can't reach the database yet: give it an external port first`,
		});
	}
	for (const change of chosen) {
		if (change.to === change.from) continue;
		if (change.serviceType === "application") {
			const row = await db.query.applications.findFirst({
				where: eq(applications.applicationId, change.serviceId),
				columns: { env: true },
			});
			if (!row?.env) continue;
			await db
				.update(applications)
				.set({
					env: rewriteEnv(row.env, change.keys, appName, change.to as string),
				})
				.where(eq(applications.applicationId, change.serviceId));
		} else {
			const row = await db.query.compose.findFirst({
				where: eq(compose.composeId, change.serviceId),
				columns: { env: true },
			});
			if (!row?.env) continue;
			await db
				.update(compose)
				.set({
					env: rewriteEnv(row.env, change.keys, appName, change.to as string),
				})
				.where(eq(compose.composeId, change.serviceId));
		}
	}
	void (async () => {
		for (const change of chosen) {
			const deployment = {
				titleLog: "Redeploy after database move",
				descriptionLog: `Database address is now ${change.to}`,
			};
			try {
				if (change.serviceType === "application") {
					await deployApplication({
						applicationId: change.serviceId,
						...deployment,
					});
				} else {
					await deployCompose({ composeId: change.serviceId, ...deployment });
				}
			} catch (error) {
				console.error(`[scale] redeploy of ${change.name} failed`, error);
			}
		}
	})();
	return { redeploying: chosen.map((change) => change.name) };
};
