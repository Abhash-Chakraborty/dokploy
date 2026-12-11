import { and, desc, eq, gte, lte } from "drizzle-orm";
import { IS_CLOUD } from "../../../constants";
import { db } from "../../../db";
import {
	applications,
	compose,
	deployments,
	mariadb,
	mongo,
	mysql,
	postgres,
	redis,
} from "../../../db/schema";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { quoteForShell } from "../ssh/elevate";
import {
	filterLogLines,
	type LogFilter,
	type LogLine,
	parseLogText,
} from "./search";

export const LOG_SERVICE_KINDS = [
	"application",
	"compose",
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
] as const;
export type LogServiceKind = (typeof LOG_SERVICE_KINDS)[number];

export type LogService = {
	appName: string;
	serverId: string | null;
	composeType?: string | null;
};

export const findLogService = async (
	kind: LogServiceKind,
	id: string,
): Promise<LogService | null> => {
	const columns = { appName: true, serverId: true } as const;
	switch (kind) {
		case "application":
			return (
				(await db.query.applications.findFirst({
					where: eq(applications.applicationId, id),
					columns,
				})) ?? null
			);
		case "compose":
			return (
				(await db.query.compose.findFirst({
					where: eq(compose.composeId, id),
					columns: { ...columns, composeType: true },
				})) ?? null
			);
		case "postgres":
			return (
				(await db.query.postgres.findFirst({
					where: eq(postgres.postgresId, id),
					columns,
				})) ?? null
			);
		case "mysql":
			return (
				(await db.query.mysql.findFirst({
					where: eq(mysql.mysqlId, id),
					columns,
				})) ?? null
			);
		case "mariadb":
			return (
				(await db.query.mariadb.findFirst({
					where: eq(mariadb.mariadbId, id),
					columns,
				})) ?? null
			);
		case "mongo":
			return (
				(await db.query.mongo.findFirst({
					where: eq(mongo.mongoId, id),
					columns,
				})) ?? null
			);
		case "redis":
			return (
				(await db.query.redis.findFirst({
					where: eq(redis.redisId, id),
					columns,
				})) ?? null
			);
	}
};

const run = async (serverId: string | null, command: string) => {
	if (serverId) return (await execAsyncRemote(serverId, command)).stdout;
	if (IS_CLOUD) return "";
	return (await execAsync(command, { maxBuffer: 64 * 1024 * 1024 })).stdout;
};

const MAX_DEPLOYMENTS = 25;
const DEPLOYMENT_TAIL_BYTES = 2 * 1024 * 1024;

export type DeploymentLogGroup = {
	deploymentId: string;
	title: string;
	status: string | null;
	createdAt: string;
	lines: LogLine[];
	matched: number;
};

/** Searches the build and deploy logs of one service's recent deployments. */
export const searchDeploymentLogs = async (
	kind: "application" | "compose",
	serviceId: string,
	filter: LogFilter,
): Promise<{ groups: DeploymentLogGroup[]; matched: number }> => {
	const service = await findLogService(kind, serviceId);
	if (!service) return { groups: [], matched: 0 };
	const owner =
		kind === "application"
			? eq(deployments.applicationId, serviceId)
			: eq(deployments.composeId, serviceId);
	// A deployment that started before the window can still log into it.
	const since = filter.since
		? new Date(filter.since.getTime() - 6 * 60 * 60_000).toISOString()
		: null;
	const rows = await db
		.select({
			deploymentId: deployments.deploymentId,
			title: deployments.title,
			status: deployments.status,
			createdAt: deployments.createdAt,
			logPath: deployments.logPath,
			serverId: deployments.serverId,
		})
		.from(deployments)
		.where(
			and(
				owner,
				since ? gte(deployments.createdAt, since) : undefined,
				filter.until
					? lte(deployments.createdAt, filter.until.toISOString())
					: undefined,
			),
		)
		.orderBy(desc(deployments.createdAt))
		.limit(MAX_DEPLOYMENTS);

	const perGroupLimit = filter.limit ?? 200;
	const groups = await Promise.all(
		rows.map(async (row) => {
			const text = await run(
				row.serverId ?? service.serverId,
				`tail -c ${DEPLOYMENT_TAIL_BYTES} ${quoteForShell(row.logPath)} 2>/dev/null || true`,
			).catch(() => "");
			// Build output has no per-line time, so the deployment's own time
			// stands in for the time filter.
			const { lines, matched } = filterLogLines(parseLogText(text, row.title), {
				...filter,
				since: null,
				until: null,
				limit: perGroupLimit,
			});
			return { ...row, lines, matched };
		}),
	);
	const matching = groups
		.filter((group) => group.matched > 0)
		.map(({ logPath: _path, serverId: _server, ...group }) => group);
	return {
		groups: matching,
		matched: matching.reduce((sum, group) => sum + group.matched, 0),
	};
};

const containerFilter = (kind: LogServiceKind, service: LogService) => {
	if (kind !== "compose") {
		return `label=com.docker.swarm.service.name=${service.appName}`;
	}
	return service.composeType === "stack"
		? `label=com.docker.stack.namespace=${service.appName}`
		: `label=com.docker.compose.project=${service.appName}`;
};

const MAX_CONTAINER_LINES = 5000;

/**
 * Reads `docker logs --timestamps` from every container of a service, newest
 * containers first, and tags each line with its container name.
 */
export const containerLogsCommand = (
	kind: LogServiceKind,
	service: LogService,
	window: { since?: Date | null; until?: Date | null },
): string => {
	if (!/^[A-Za-z0-9_.-]+$/.test(service.appName)) {
		throw new Error("Unexpected service name");
	}
	const flags = [
		"--timestamps",
		`--tail ${MAX_CONTAINER_LINES}`,
		window.since ? `--since ${window.since.toISOString()}` : "",
		window.until ? `--until ${window.until.toISOString()}` : "",
	]
		.filter(Boolean)
		.join(" ");
	return [
		`for id in $(docker ps -a --filter ${quoteForShell(containerFilter(kind, service))} --format '{{.ID}}' | head -n 10); do`,
		`  name=$(docker inspect --format '{{.Name}}' "$id" | sed 's#^/##')`,
		`  docker logs ${flags} "$id" 2>&1 | sed "s#^#$name\\t#"`,
		"done",
	].join("\n");
};

export const searchContainerLogs = async (
	kind: LogServiceKind,
	serviceId: string,
	filter: LogFilter,
): Promise<{ lines: LogLine[]; matched: number }> => {
	const service = await findLogService(kind, serviceId);
	if (!service) return { lines: [], matched: 0 };
	const output = await run(
		service.serverId,
		containerLogsCommand(kind, service, filter),
	);
	const lines = output
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => {
			const tab = line.indexOf("\t");
			const source = tab > 0 ? line.slice(0, tab) : undefined;
			return parseLogText(tab > 0 ? line.slice(tab + 1) : line, source)[0];
		})
		.filter((line): line is LogLine => !!line)
		.sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
	return filterLogLines(lines, filter);
};
