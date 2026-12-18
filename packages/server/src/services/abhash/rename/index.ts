import path from "node:path";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { quote } from "shell-quote";
import { paths } from "../../../constants";
import { db } from "../../../db";
import {
	abhashBlueGreen,
	abhashDatabaseReplica,
	abhashSecret,
	abhashUsageSample,
	applications,
	compose,
	libsql,
	mariadb,
	mongo,
	mounts,
	mysql,
	postgres,
	projects,
	redis,
	volumeBackups,
} from "../../../db/schema";
import { mechanizeDockerContainer } from "../../../utils/builders";
import {
	removeService,
	waitForSwarmServiceConvergence,
} from "../../../utils/docker/utils";
import { KEEP_DOCKER_ENV } from "../../../utils/process/docker-env";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import {
	readConfig,
	readRemoteConfig,
	removeTraefikConfig,
	writeConfig,
	writeConfigRemote,
} from "../../../utils/traefik/application";
import { manageDomain } from "../../../utils/traefik/domain";
import { removeForwardAuthMiddleware } from "../../../utils/traefik/forward-auth";
import {
	deleteAllMiddlewares,
	removePathMiddlewares,
} from "../../../utils/traefik/middleware";
import { createRedirectMiddleware } from "../../../utils/traefik/redirect";
import { createSecurityMiddleware } from "../../../utils/traefik/security";
import { deployApplication, findApplicationById } from "../../application";
import { deployCompose } from "../../compose";
import { deployLibsql } from "../../libsql";
import { deployMariadb } from "../../mariadb";
import { deployMongo } from "../../mongo";
import { deployMySql } from "../../mysql";
import { resolveServiceNetworks } from "../../network";
import { deployPostgres } from "../../postgres";
import { deployRedis } from "../../redis";
import {
	findService,
	isApplication,
	isCompose,
	type TransferableService,
	updateStatus,
} from "../../transfer";
import { syncEdgeForDomain } from "../edge";
import { organizationServices } from "../scale/move";
import { readSecretValue } from "../vault/secrets";
import {
	buildRenamePlan,
	checkNewName,
	DATABASE_TYPES,
	findNameReferences,
	type PlannedReference,
	type PlannedVolume,
	RenameError,
	type RenamePlan,
	type RenameServiceType,
	renamedVolume,
	rewriteNameReferences,
	rewriteTraefikConfig,
	withAlias,
} from "./logic";

export * from "./logic";

type Logger = (line: string) => void;

export type RenameInput = {
	serviceType: RenameServiceType;
	serviceId: string;
	newAppName: string;
	organizationId: string;
};

export type RenameOptions = {
	/** Rewrite the env of services that name the old host, and redeploy them. */
	updateReferences: boolean;
	/** Applications and databases: answer to the old name too, until it is removed. */
	keepAlias: boolean;
};

const q = (value: string) => quote([value]);

const runOn = (serverId: string | null, command: string) =>
	serverId ? execAsyncRemote(serverId, command) : execAsync(command);

const errorMessage = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const fail = (message: string): never => {
	throw new TRPCError({ code: "BAD_REQUEST", message });
};

const tableFor = (serviceType: RenameServiceType) => {
	switch (serviceType) {
		case "application":
			return { table: applications, id: applications.applicationId };
		case "compose":
			return { table: compose, id: compose.composeId };
		case "postgres":
			return { table: postgres, id: postgres.postgresId };
		case "mysql":
			return { table: mysql, id: mysql.mysqlId };
		case "mariadb":
			return { table: mariadb, id: mariadb.mariadbId };
		case "mongo":
			return { table: mongo, id: mongo.mongoId };
		case "redis":
			return { table: redis, id: redis.redisId };
		case "libsql":
			return { table: libsql, id: libsql.libsqlId };
	}
};

/** Volume-backup rows carry one id column per service type. */
const volumeBackupOwner = (serviceType: RenameServiceType) => {
	switch (serviceType) {
		case "application":
			return volumeBackups.applicationId;
		case "compose":
			return volumeBackups.composeId;
		case "postgres":
			return volumeBackups.postgresId;
		case "mysql":
			return volumeBackups.mysqlId;
		case "mariadb":
			return volumeBackups.mariadbId;
		case "mongo":
			return volumeBackups.mongoId;
		case "redis":
			return volumeBackups.redisId;
		case "libsql":
			return volumeBackups.libsqlId;
	}
};

/** Is the name free in Dokploy's records, for every kind of service? */
const nameTakenInDokploy = async (name: string) => {
	const checks = [
		db.query.applications.findFirst({
			where: eq(applications.appName, name),
			columns: { applicationId: true },
		}),
		db.query.compose.findFirst({
			where: eq(compose.appName, name),
			columns: { composeId: true },
		}),
		db.query.postgres.findFirst({
			where: eq(postgres.appName, name),
			columns: { postgresId: true },
		}),
		db.query.mysql.findFirst({
			where: eq(mysql.appName, name),
			columns: { mysqlId: true },
		}),
		db.query.mariadb.findFirst({
			where: eq(mariadb.appName, name),
			columns: { mariadbId: true },
		}),
		db.query.mongo.findFirst({
			where: eq(mongo.appName, name),
			columns: { mongoId: true },
		}),
		db.query.redis.findFirst({
			where: eq(redis.appName, name),
			columns: { redisId: true },
		}),
		db.query.libsql.findFirst({
			where: eq(libsql.appName, name),
			columns: { libsqlId: true },
		}),
	];
	return (await Promise.all(checks)).some(Boolean);
};

/** Does anything on the server already use the new name? */
const nameTakenOnServer = async (serverId: string | null, name: string) => {
	const { stdout } = await runOn(
		serverId,
		[
			`docker service inspect ${q(name)} >/dev/null 2>&1 && echo "a Swarm service";`,
			`[ -n "$(docker ps -aq --filter ${q(`label=com.docker.compose.project=${name}`)})" ] && echo "a compose project";`,
			`[ -n "$(docker ps -aq --filter ${q(`label=com.docker.stack.namespace=${name}`)})" ] && echo "a stack";`,
			"true",
		].join(" "),
	);
	return stdout
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean);
};

const dirExists = async (serverId: string | null, dir: string) =>
	(
		await runOn(serverId, `[ -e ${q(dir)} ] && echo yes || echo no`)
	).stdout.trim() === "yes";

/**
 * Every volume that belongs to the service: its volume mounts, the volumes
 * compose made for the project, and a Postgres WAL archive. Names are never
 * matched by prefix alone, so another service called <name>-something is safe.
 */
const collectVolumes = async (
	service: TransferableService,
	from: string,
): Promise<string[]> => {
	const serverId = service.serverId ?? null;
	const names = new Set<string>();
	for (const mount of service.mounts) {
		if (mount.type === "volume" && mount.volumeName)
			names.add(mount.volumeName);
	}
	const lists: string[] = [];
	if (isCompose(service)) {
		lists.push(
			`docker volume ls -q --filter ${q(`label=com.docker.compose.project=${from}`)}`,
			`docker volume ls -q --filter ${q(`label=com.docker.stack.namespace=${from}`)}`,
		);
	}
	if ("postgresId" in service) {
		lists.push(
			`docker volume inspect -f '{{.Name}}' ${q(`${from}-wal`)} 2>/dev/null || true`,
		);
	}
	if (lists.length > 0) {
		const { stdout } = await runOn(serverId, lists.join("; "));
		for (const line of stdout.split("\n")) {
			const name = line.trim();
			if (name) names.add(name);
		}
	}
	return [...names].sort();
};

const volumeSize = async (serverId: string | null, volume: string) => {
	const { stdout } = await runOn(
		serverId,
		`docker run --rm -v ${q(volume)}:/v:ro alpine du -sk /v 2>/dev/null | cut -f1 || true`,
	).catch(() => ({ stdout: "" }));
	const kib = Number.parseInt(stdout.trim(), 10);
	return Number.isFinite(kib) ? kib * 1024 : null;
};

const volumeExists = async (serverId: string | null, volume: string) =>
	(
		await runOn(
			serverId,
			`docker volume inspect ${q(volume)} >/dev/null 2>&1 && echo yes || echo no`,
		)
	).stdout.trim() === "yes";

/** Services elsewhere in the organization whose env names the old host. */
const collectReferences = async (
	organizationId: string,
	service: TransferableService,
	from: string,
): Promise<PlannedReference[]> => {
	const ownId = isApplication(service)
		? service.applicationId
		: isCompose(service)
			? service.composeId
			: null;
	return (await organizationServices(organizationId))
		.filter((s) => s.serviceId !== ownId)
		.flatMap((s) => {
			const keys = findNameReferences(s.env, from);
			return keys.length > 0
				? [
						{
							serviceType: s.serviceType,
							serviceId: s.serviceId,
							name: s.name,
							keys,
						},
					]
				: [];
		});
};

/** Shared env and vault secrets that name the old host. Reported only. */
const collectManualReferences = async (
	organizationId: string,
	from: string,
): Promise<string[]> => {
	const found: string[] = [];
	const projectRows = await db.query.projects.findMany({
		where: eq(projects.organizationId, organizationId),
		columns: { projectId: true, name: true, env: true },
		with: {
			environments: { columns: { name: true, env: true } },
		},
	});
	for (const project of projectRows) {
		if (findNameReferences(project.env, from).length > 0) {
			found.push(`shared env of project ${project.name}`);
		}
		for (const environment of project.environments) {
			if (findNameReferences(environment.env, from).length > 0) {
				found.push(`env of ${project.name} / ${environment.name}`);
			}
		}
	}
	const secrets = await db.query.abhashSecret
		.findMany({ where: eq(abhashSecret.organizationId, organizationId) })
		.catch(() => []);
	for (const secret of secrets) {
		const value = await readSecretValue(secret).catch(() => null);
		if (value && findNameReferences(`V=${value}`, from).length > 0) {
			found.push(`vault secret ${secret.name}`);
		}
	}
	return found;
};

/** Can the application's image be tagged under the new name instead of built again? */
const canReuseImage = async (
	service: TransferableService,
	from: string,
): Promise<boolean> => {
	if (!isApplication(service)) return false;
	if (service.sourceType === "docker") return true;
	if (service.registry || service.buildRegistry || service.buildServerId) {
		return false;
	}
	const { stdout } = await runOn(
		service.serverId ?? null,
		`docker image inspect ${q(`${from}:latest`)} >/dev/null 2>&1 && echo yes || echo no`,
	).catch(() => ({ stdout: "no" }));
	return stdout.trim() === "yes";
};

type Prepared = {
	service: TransferableService;
	plan: RenamePlan;
	from: string;
	to: string;
	serverId: string | null;
	reuseImage: boolean;
	stopFirst: boolean;
};

const prepare = async (input: RenameInput): Promise<Prepared> => {
	const service = await findService(input.serviceType, input.serviceId);
	if (service.environment.project.organizationId !== input.organizationId) {
		throw new TRPCError({
			code: "UNAUTHORIZED",
			message: "You can't rename this service",
		});
	}
	const from = service.appName;
	let to: string;
	try {
		to = checkNewName(from, input.newAppName);
	} catch (error) {
		if (error instanceof RenameError) fail(error.message);
		throw error;
	}
	const serverId = service.serverId ?? null;

	const status = isCompose(service)
		? service.composeStatus
		: service.applicationStatus;
	if (status === "running") {
		fail("A deployment of this service is running. Wait for it to finish.");
	}
	if (await nameTakenInDokploy(to)) {
		fail(`Another service is already called ${to}`);
	}
	const onServer = await nameTakenOnServer(serverId, to);
	if (onServer.length > 0) {
		fail(`The server already has ${onServer.join(" and ")} called ${to}`);
	}
	const baseDir = isCompose(service)
		? paths(!!serverId).COMPOSE_PATH
		: paths(!!serverId).APPLICATIONS_PATH;
	if (await dirExists(serverId, path.join(baseDir, to))) {
		fail(`${path.join(baseDir, to)} already exists on the server`);
	}
	if (isApplication(service)) {
		const blueGreen = await db.query.abhashBlueGreen.findFirst({
			where: eq(abhashBlueGreen.applicationId, service.applicationId),
			columns: { strategy: true },
		});
		if (blueGreen && blueGreen.strategy !== "rolling") {
			fail(
				"Switch the deploy strategy back to rolling before renaming; blue-green and canary keep copies under the current name.",
			);
		}
	}
	if (DATABASE_TYPES.includes(input.serviceType)) {
		const replica = await db.query.abhashDatabaseReplica.findFirst({
			where: eq(abhashDatabaseReplica.primaryId, input.serviceId),
			columns: { id: true },
		});
		if (replica) {
			fail("Remove the database's replicas before renaming it.");
		}
	}

	const names = await collectVolumes(service, from);
	const volumes: PlannedVolume[] = [];
	for (const name of names) {
		const target = renamedVolume(name, from, to);
		if (target && (await volumeExists(serverId, target))) {
			fail(`The server already has a volume called ${target}`);
		}
		volumes.push({
			from: name,
			to: target,
			sizeBytes: target ? await volumeSize(serverId, name) : null,
		});
	}
	const references = await collectReferences(
		input.organizationId,
		service,
		from,
	);
	const manualReferences = await collectManualReferences(
		input.organizationId,
		from,
	);
	const reuseImage = await canReuseImage(service, from);
	const moving = volumes.some((v) => v.to !== null);
	const stopFirst =
		isApplication(service) &&
		(moving || (service.ports?.length ?? 0) > 0 || service.replicas === 0);

	const plan = buildRenamePlan({
		serviceType: input.serviceType,
		from,
		to,
		volumes,
		references,
		manualReferences,
		reuseImage,
		domains: isApplication(service) ? service.domains.length : 0,
		stopFirst,
	});
	return { service, plan, from, to, serverId, reuseImage, stopFirst };
};

/** What a rename would do. Changes nothing. */
export const planRename = async (input: RenameInput) =>
	(await prepare(input)).plan;

const waitForNoContainers = async (
	serverId: string | null,
	filter: string,
	log: Logger,
) => {
	for (let i = 0; i < 60; i++) {
		const { stdout } = await runOn(
			serverId,
			`docker ps -aq --filter ${q(filter)}`,
		);
		if (!stdout.trim()) return;
		await sleep(2000);
	}
	log(`  Containers with ${filter} are still there after 2 minutes`);
};

const stopOld = async (p: Prepared, log: Logger) => {
	const { service, from, serverId } = p;
	if (isCompose(service)) {
		if (service.composeType === "stack") {
			log(`Removing the stack ${from} (volumes stay)`);
			await runOn(
				serverId,
				`docker network disconnect ${q(from)} dokploy-traefik >/dev/null 2>&1; docker stack rm ${q(from)}`,
			);
			await waitForNoContainers(
				serverId,
				`label=com.docker.stack.namespace=${from}`,
				log,
			);
		} else {
			log(`Stopping the stack ${from} (volumes stay)`);
			await runOn(
				serverId,
				`docker network disconnect ${q(from)} dokploy-traefik >/dev/null 2>&1; env -i PATH="$PATH" ${KEEP_DOCKER_ENV} docker compose -p ${q(from)} down`,
			);
		}
		return;
	}
	log(`Stopping the Swarm service ${from}`);
	await runOn(
		serverId,
		`docker service scale ${q(from)}=0 >/dev/null 2>&1 || true`,
	);
	await waitForNoContainers(
		serverId,
		`label=com.docker.swarm.service.name=${from}`,
		log,
	);
};

/** Brings the old service back when the rename stops before the switch. */
const startOld = async (p: Prepared, log: Logger) => {
	const { service, from, serverId } = p;
	try {
		if (isCompose(service)) {
			log("Starting the old stack again");
			await deployCompose({
				composeId: service.composeId,
				titleLog: "Restart after a failed rename",
				descriptionLog: `Rename to ${p.to} stopped before the switch`,
			});
			return;
		}
		const replicas = isApplication(service) ? service.replicas : 1;
		log(`Starting ${from} again`);
		await runOn(
			serverId,
			`docker service scale ${q(from)}=${replicas} >/dev/null 2>&1 || true`,
		);
	} catch (error) {
		log(`  Could not start the old service: ${errorMessage(error)}`);
	}
};

const copyVolume = async (
	serverId: string | null,
	volume: PlannedVolume & { to: string },
	from: string,
	log: Logger,
) => {
	log(`Copying volume ${volume.from} to ${volume.to}`);
	await runOn(
		serverId,
		[
			`docker volume create --label ${q(`com.abhash.renamed-from=${volume.from}`)} ${q(volume.to)} >/dev/null`,
			`docker run --rm -v ${q(volume.from)}:/from:ro -v ${q(volume.to)}:/to alpine sh -c 'cp -a /from/. /to/'`,
		].join(" && "),
	);
	const count = `cd /v && echo "$(find . | wc -l) $(find . -type f -exec stat -c %s {} + 2>/dev/null | awk '{s+=$1} END {print s+0}')"`;
	const measure = async (name: string) =>
		(
			await runOn(
				serverId,
				`docker run --rm -v ${q(name)}:/v:ro alpine sh -c ${q(count)}`,
			)
		).stdout.trim();
	const [before, after] = [
		await measure(volume.from),
		await measure(volume.to),
	];
	if (before !== after) {
		throw new Error(
			`The copy of ${volume.from} doesn't match (files and bytes ${before} vs ${after}); ${from} keeps running from the old volume`,
		);
	}
	const [files, bytes] = after.split(" ");
	log(`  ${files} entries, ${bytes} bytes, matching`);
};

const moveDir = async (
	serverId: string | null,
	fromDir: string,
	toDir: string,
	log: Logger,
) => {
	if (!(await dirExists(serverId, fromDir))) return false;
	log(`Moving ${fromDir} to ${toDir}`);
	await runOn(serverId, `mv ${q(fromDir)} ${q(toDir)}`);
	return true;
};

/** The database switch: one transaction for the name and everything that stores it. */
const switchName = async (p: Prepared, keepAlias: boolean) => {
	const { service, from, to } = p;
	const { table, id } = tableFor(serviceTypeOf(service));
	let networkSwarm: unknown;
	if (keepAlias && !isCompose(service)) {
		const current = await resolveServiceNetworks(
			service as Parameters<typeof resolveServiceNetworks>[0],
		);
		networkSwarm = withAlias(current, from);
	}
	await db.transaction(async (tx) => {
		await tx
			.update(table)
			.set({
				appName: to,
				...(networkSwarm ? { networkSwarm } : {}),
			} as never)
			.where(eq(id, serviceIdOf(service)));
		const owner = serviceTypeOf(service);
		for (const mount of service.mounts) {
			if (mount.type !== "volume" || !mount.volumeName) continue;
			const next = renamedVolume(mount.volumeName, from, to);
			if (next) {
				await tx
					.update(mounts)
					.set({ volumeName: next })
					.where(eq(mounts.mountId, mount.mountId));
			}
		}
		const backups = await tx.query.volumeBackups.findMany({
			where: eq(volumeBackupOwner(owner), serviceIdOf(service)),
			columns: { volumeBackupId: true, volumeName: true },
		});
		for (const backup of backups) {
			const next = renamedVolume(backup.volumeName, from, to);
			if (next) {
				await tx
					.update(volumeBackups)
					.set({ volumeName: next })
					.where(eq(volumeBackups.volumeBackupId, backup.volumeBackupId));
			}
		}
		await tx
			.update(abhashUsageSample)
			.set({ appName: to })
			.where(eq(abhashUsageSample.appName, from));
	});
};

const serviceTypeOf = (service: TransferableService): RenameServiceType => {
	if ("applicationId" in service) return "application";
	if ("composeId" in service) return "compose";
	if ("postgresId" in service) return "postgres";
	if ("mysqlId" in service) return "mysql";
	if ("mariadbId" in service) return "mariadb";
	if ("mongoId" in service) return "mongo";
	if ("redisId" in service) return "redis";
	return "libsql";
};

const serviceIdOf = (service: TransferableService): string => {
	const s = service as Record<string, unknown>;
	return (s.applicationId ??
		s.composeId ??
		s.postgresId ??
		s.mysqlId ??
		s.mariadbId ??
		s.mongoId ??
		s.redisId ??
		s.libsqlId) as string;
};

const deployDatabase = (type: RenameServiceType, id: string, log: Logger) => {
	const onData = (line: unknown) => log(`  ${String(line).trimEnd()}`);
	switch (type) {
		case "postgres":
			return deployPostgres(id, onData);
		case "mysql":
			return deployMySql(id, onData);
		case "mariadb":
			return deployMariadb(id, onData);
		case "mongo":
			return deployMongo(id, onData);
		case "redis":
			return deployRedis(id, onData);
		case "libsql":
			return deployLibsql(id, onData);
		default:
			throw new Error(`${type} is not a database`);
	}
};

/** Traefik: the file under the new name, then the old file and middlewares go. */
const moveTraefik = async (p: Prepared, log: Logger) => {
	const before = p.service;
	if (!isApplication(before)) return;
	const after = await findApplicationById(before.applicationId);
	const old = before.serverId
		? await readRemoteConfig(before.serverId, p.from)
		: readConfig(p.from);
	if (old) {
		const text = rewriteTraefikConfig(old, p.from, p.to);
		if (after.serverId) await writeConfigRemote(after.serverId, p.to, text);
		else writeConfig(p.to, text);
	}
	for (const domain of after.domains) await manageDomain(after, domain);
	for (const security of after.security)
		await createSecurityMiddleware(after, security);
	for (const redirect of after.redirects)
		await createRedirectMiddleware(after, redirect);
	log(`Traefik now routes ${after.domains.length} domain(s) to ${p.to}`);
	for (const domain of before.domains) {
		await removePathMiddlewares(before, domain.uniqueConfigKey).catch(() => {});
		await removeForwardAuthMiddleware(before, domain.uniqueConfigKey).catch(
			() => {},
		);
	}
	await deleteAllMiddlewares(before).catch(() => {});
	await removeTraefikConfig(p.from, before.serverId);
};

const updateReferences = async (p: Prepared, log: Logger) => {
	for (const ref of p.plan.references) {
		const { table, id } = tableFor(ref.serviceType);
		const row = (await db
			.select({ env: (table as typeof applications).env })
			.from(table as typeof applications)
			.where(eq(id as typeof applications.applicationId, ref.serviceId))
			.limit(1)) as { env: string | null }[];
		const env = row[0]?.env;
		if (!env) continue;
		await db
			.update(table as typeof applications)
			.set({ env: rewriteNameReferences(env, ref.keys, p.from, p.to) })
			.where(eq(id as typeof applications.applicationId, ref.serviceId));
		log(`${ref.name}: ${ref.keys.join(", ")} now name ${p.to}, redeploying`);
		try {
			const deployment = {
				titleLog: "Redeploy after a rename",
				descriptionLog: `${p.from} is now ${p.to}`,
			};
			if (ref.serviceType === "application") {
				await deployApplication({
					applicationId: ref.serviceId,
					...deployment,
				});
			} else {
				await deployCompose({ composeId: ref.serviceId, ...deployment });
			}
		} catch (error) {
			log(`  Redeploy of ${ref.name} failed: ${errorMessage(error)}`);
		}
	}
};

export type RenameResult = {
	from: string;
	to: string;
	oldVolumes: string[];
	downtimeMs: number | null;
	manualReferences: string[];
};

/**
 * Renames a deployed service. Before the switch every step can be undone and
 * is; after it the service runs under the new name and only a failed deploy
 * is left to retry. Old volumes are never deleted.
 */
export const renameService = async (
	input: RenameInput,
	options: RenameOptions,
	log: Logger,
): Promise<RenameResult> => {
	const p = await prepare(input);
	const { service, from, to, serverId } = p;
	const type = input.serviceType;
	const isDatabase = DATABASE_TYPES.includes(type);
	const keepAlias = options.keepAlias && !isCompose(service);
	const moving = p.plan.volumes.filter(
		(v): v is PlannedVolume & { to: string } => v.to !== null,
	);
	const { APPLICATIONS_PATH, COMPOSE_PATH, MONITORING_PATH } = paths(
		!!serverId,
	);
	const baseDir = isCompose(service) ? COMPOSE_PATH : APPLICATIONS_PATH;
	const stops = isCompose(service) || isDatabase || p.stopFirst;

	log(`Renaming ${from} to ${to}`);
	await updateStatus(type, input.serviceId, "running");
	let stoppedAt: number | null = null;
	let movedDir = false;
	const copied: string[] = [];
	try {
		if (stops) {
			await stopOld(p, log);
			stoppedAt = Date.now();
		}
		if (
			isApplication(service) &&
			p.reuseImage &&
			service.sourceType !== "docker"
		) {
			log(`Tagging ${from}:latest as ${to}:latest`);
			await runOn(
				serverId,
				`docker tag ${q(`${from}:latest`)} ${q(`${to}:latest`)}`,
			);
		}
		for (const volume of moving) {
			await copyVolume(serverId, volume, from, log);
			copied.push(volume.to);
		}
		movedDir = await moveDir(
			serverId,
			path.join(baseDir, from),
			path.join(baseDir, to),
			log,
		);
		await switchName(p, keepAlias);
		log(`Dokploy now knows the service as ${to}`);
	} catch (error) {
		log(`Rename stopped before the switch: ${errorMessage(error)}`);
		if (movedDir) {
			await runOn(
				serverId,
				`mv ${q(path.join(baseDir, to))} ${q(path.join(baseDir, from))}`,
			).catch(() => {});
		}
		if (copied.length > 0) {
			log(`Copies left on the server for you to delete: ${copied.join(", ")}`);
		}
		if (stoppedAt !== null) await startOld(p, log);
		await updateStatus(type, input.serviceId, "error");
		throw error;
	}

	try {
		if (isApplication(service)) {
			if (stops) await removeService(from, serverId);
			const fresh = await findApplicationById(service.applicationId);
			if (p.reuseImage) {
				log(`Starting the Swarm service ${to}`);
				await mechanizeDockerContainer(fresh);
			} else {
				log(`Deploying ${to}; follow the build on the Deployments tab`);
				await deployApplication({
					applicationId: service.applicationId,
					titleLog: "Deploy after a rename",
					descriptionLog: `${from} is now ${to}`,
				});
			}
			await waitForSwarmServiceConvergence(to, serverId, {
				timeoutMs: 5 * 60_000,
			});
			await moveTraefik(p, log);
			if (!stops) {
				log(`Removing the old Swarm service ${from}`);
				await removeService(from, serverId);
			}
			await moveDir(
				serverId,
				path.join(MONITORING_PATH, from),
				path.join(MONITORING_PATH, to),
				log,
			).catch(() => {});
			await syncEdgeForDomain({ applicationId: service.applicationId });
		} else if (isCompose(service)) {
			log(`Deploying the stack as ${to}; follow it on the Deployments tab`);
			await deployCompose({
				composeId: service.composeId,
				titleLog: "Deploy after a rename",
				descriptionLog: `${from} is now ${to}`,
			});
			await syncEdgeForDomain({ composeId: service.composeId });
		} else {
			await removeService(from, serverId);
			log(`Deploying the database as ${to}`);
			await deployDatabase(type, input.serviceId, log);
			await waitForSwarmServiceConvergence(to, serverId, {
				timeoutMs: 5 * 60_000,
			});
		}
		const downtimeMs = stoppedAt === null ? null : Date.now() - stoppedAt;
		if (downtimeMs !== null) {
			log(`${to} is up, ${Math.round(downtimeMs / 1000)} s after the stop`);
		}
		await updateStatus(type, input.serviceId, "done");
		if (options.updateReferences) await updateReferences(p, log);
		if (moving.length > 0) {
			log(
				`Old volumes kept, delete them when you're sure: ${moving.map((v) => v.from).join(", ")}`,
			);
		}
		if (keepAlias) {
			log(
				`${from} still answers as a network alias; remove it in Advanced > Swarm settings once nothing uses it`,
			);
		}
		if (p.plan.manualReferences.length > 0) {
			log(`Still naming ${from}: ${p.plan.manualReferences.join(", ")}`);
		}
		return {
			from,
			to,
			oldVolumes: moving.map((v) => v.from),
			downtimeMs,
			manualReferences: p.plan.manualReferences,
		};
	} catch (error) {
		await updateStatus(type, input.serviceId, "error");
		log(
			`${to} is the new name, but starting it failed: ${errorMessage(error)}. Run Deploy to try again; the old volumes are untouched.`,
		);
		throw error;
	}
};
