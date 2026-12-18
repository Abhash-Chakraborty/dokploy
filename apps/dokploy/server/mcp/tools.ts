import type { appRouter } from "@/server/api/root";
import { ABHASH_TOOLS } from "./abhash-tools";
import { BLUE_GREEN_TOOLS } from "./blue-green-tools";
import { CICD_TOOLS } from "./cicd-tools";
import { DEPLOY_TOOLS } from "./deploy-tools";
import { RENAME_TOOLS } from "./rename-tools";
import { RESOURCE_TOOLS } from "./resource-tools";
import { SCALE_TOOLS } from "./scale-tools";
import { SECURITY_TOOLS } from "./security-tools";
import { SERVICE_TOOLS } from "./service-tools";
import { UPKEEP_TOOLS } from "./upkeep-tools";

type Caller = ReturnType<(typeof appRouter)["createCaller"]>;

export interface McpTool {
	name: string;
	description: string;
	/** MCP hints, so a client can warn before a destructive call. */
	annotations?: {
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
	};
	inputSchema: {
		type: "object";
		properties: Record<string, unknown>;
		required?: string[];
	};
	/**
	 * Returns credential values by design. Never offered to the assistant's
	 * model, whatever the policy says.
	 */
	revealsSecrets?: boolean;
	/**
	 * The right the tool's main procedure checks, as resource:action. Named in
	 * a refusal when the procedure's own message doesn't say which is missing.
	 */
	needs?: string;
	run: (caller: Caller, args: Record<string, unknown>) => Promise<unknown>;
}

const str = (value: unknown) => (typeof value === "string" ? value : undefined);

const num = (value: unknown, fallback: number, min: number, max: number) =>
	typeof value === "number" && Number.isFinite(value)
		? Math.min(Math.max(Math.round(value), min), max)
		: fallback;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const required = (value: unknown, name: string) => {
	const asString = str(value);
	if (!asString)
		throw new Error(`\`${name}\` is required and must be a string`);
	return asString;
};

/**
 * Read-only tools only.
 *
 * Every one goes through the same tRPC caller the dashboard uses, so an agent
 * inherits exactly the permissions of the API key it authenticated with — no
 * parallel authorization path to keep in sync.
 */
export const TOOLS: McpTool[] = [
	{
		name: "list_projects",
		description:
			"List every project in the organization with its environments. Start here to discover what exists before drilling into services.",
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => {
			const projects = await caller.project.all();
			return projects.map((project) => ({
				projectId: project.projectId,
				name: project.name,
				description: project.description,
				createdAt: project.createdAt,
				environments: (project.environments ?? []).map((environment) => ({
					environmentId: environment.environmentId,
					name: environment.name,
				})),
			}));
		},
	},
	{
		name: "list_services",
		description:
			"List the services (applications, compose stacks and databases) in one environment, with their current status. Requires an environmentId from list_projects.",
		inputSchema: {
			type: "object",
			properties: {
				environmentId: {
					type: "string",
					description: "Environment to list services for.",
				},
			},
			required: ["environmentId"],
		},
		run: async (caller, args) => {
			const environmentId = required(args.environmentId, "environmentId");
			const environment = await caller.environment.one({ environmentId });
			const collect = <T extends Record<string, unknown>>(
				items: T[] | undefined,
				type: string,
				idKey: string,
				statusKey: string,
			) =>
				(items ?? []).map((item) => ({
					type,
					id: item[idKey],
					name: item.name,
					appName: item.appName,
					status: item[statusKey] ?? "idle",
					serverId: item.serverId ?? null,
				}));

			return [
				...collect(
					environment.applications,
					"application",
					"applicationId",
					"applicationStatus",
				),
				...collect(
					environment.compose,
					"compose",
					"composeId",
					"composeStatus",
				),
				...collect(
					environment.postgres,
					"postgres",
					"postgresId",
					"applicationStatus",
				),
				...collect(environment.mysql, "mysql", "mysqlId", "applicationStatus"),
				...collect(
					environment.mariadb,
					"mariadb",
					"mariadbId",
					"applicationStatus",
				),
				...collect(environment.mongo, "mongo", "mongoId", "applicationStatus"),
				...collect(environment.redis, "redis", "redisId", "applicationStatus"),
			];
		},
	},
	{
		name: "get_application",
		description:
			"Full detail for one application: build settings, source, domains, environment variables and current status.",
		inputSchema: {
			type: "object",
			properties: {
				applicationId: { type: "string", description: "Application to fetch." },
			},
			required: ["applicationId"],
		},
		run: async (caller, args) =>
			caller.application.one({
				applicationId: required(args.applicationId, "applicationId"),
			}),
	},
	{
		name: "list_deployments",
		description:
			"Recent deployments for an application or compose stack, newest first, with status and error message. Use this to see whether a deploy succeeded and when.",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string", description: "applicationId or composeId." },
				type: {
					type: "string",
					enum: ["application", "compose"],
					description: "Which kind of service the id refers to.",
				},
				limit: {
					type: "number",
					description: "How many to return, 1 to 50. Defaults to 10.",
				},
			},
			required: ["id", "type"],
		},
		run: async (caller, args) => {
			const id = required(args.id, "id");
			const type = required(args.type, "type");
			const limit = num(args.limit, 10, 1, 50);
			const list =
				type === "compose"
					? await caller.deployment.allByCompose({ composeId: id })
					: await caller.deployment.all({ applicationId: id });
			return Array.isArray(list) ? list.slice(0, limit) : list;
		},
	},
	{
		name: "get_deployment_log",
		description:
			"The build and deploy log of one deployment, last lines only. Read this when a deployment ends in error.",
		inputSchema: {
			type: "object",
			properties: {
				deploymentId: {
					type: "string",
					description: "Deployment from list_deployments.",
				},
				tail: {
					type: "number",
					description: "Lines from the end, 1 to 2000. Defaults to 200.",
				},
			},
			required: ["deploymentId"],
		},
		run: async (caller, args) =>
			caller.deployment.readLogs({
				deploymentId: required(args.deploymentId, "deploymentId"),
				tail: num(args.tail, 200, 1, 2000),
			}),
	},
	{
		name: "wait_for_deployment",
		description:
			"Waits for a deployment to finish, checking every 3 seconds, and returns its final status and error message. Gives up after the timeout and reports it still running.",
		inputSchema: {
			type: "object",
			properties: {
				deploymentId: {
					type: "string",
					description:
						"Deployment from deploy_application or list_deployments.",
				},
				timeoutSeconds: {
					type: "number",
					description: "How long to wait, up to 600. Defaults to 300.",
				},
			},
			required: ["deploymentId"],
		},
		run: async (caller, args) => {
			const deploymentId = required(args.deploymentId, "deploymentId");
			const deadline =
				Date.now() + num(args.timeoutSeconds, 300, 1, 600) * 1000;
			let row = await caller.abhashLogs.deploymentStatus({ deploymentId });
			while (row.status === "running" && Date.now() < deadline) {
				await sleep(3_000);
				row = await caller.abhashLogs.deploymentStatus({ deploymentId });
			}
			return {
				deploymentId,
				status: row.status,
				finished: row.status !== "running",
				errorMessage: row.errorMessage,
				startedAt: row.startedAt,
				finishedAt: row.finishedAt,
				...(row.status === "error"
					? { hint: "Read the log with get_deployment_log." }
					: {}),
			};
		},
	},
	{
		name: "read_service_logs",
		description:
			"Recent container logs of a running application or compose stack (every container of the stack). Use it when a deploy succeeded but the service misbehaves.",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string", description: "applicationId or composeId." },
				type: {
					type: "string",
					enum: ["application", "compose"],
					description: "Which kind of service the id refers to.",
				},
				tail: {
					type: "number",
					description: "Lines to return, 1 to 2000. Defaults to 200.",
				},
			},
			required: ["id"],
		},
		run: async (caller, args) => {
			const result = await caller.abhashLogs.containers({
				kind: str(args.type) === "compose" ? "compose" : "application",
				serviceId: required(args.id, "id"),
				limit: num(args.tail, 200, 1, 2000),
			});
			return (result?.lines ?? []).map((line) =>
				[line.time, line.source && `[${line.source}]`, line.message]
					.filter(Boolean)
					.join(" "),
			);
		},
	},
	{
		name: "fleet_overview",
		description:
			"Health of every server in the organization at once: Docker and Traefik versions, Swarm state, container counts, disk and memory headroom, and any version drift between servers.",
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => caller.server.fleetOverview(),
	},
	{
		name: "host_capabilities",
		description:
			"What a host can currently do — Docker reachable, Swarm active, Traefik managed, config present. Use this to explain why a panel feature is unavailable.",
		inputSchema: {
			type: "object",
			properties: {
				serverId: {
					type: "string",
					description:
						"Remote server to check. Omit for the Dokploy host itself.",
				},
			},
		},
		run: async (caller, args) =>
			caller.settings.getHostCapabilities({ serverId: str(args.serverId) }),
	},
	{
		name: "list_containers",
		description: "Docker containers on a server, with image, state and status.",
		inputSchema: {
			type: "object",
			properties: {
				serverId: {
					type: "string",
					description:
						"Remote server to inspect. Omit for the Dokploy host itself.",
				},
			},
		},
		run: async (caller, args) =>
			caller.docker.getContainers({ serverId: str(args.serverId) }),
	},
	{
		name: "prune_preview",
		description:
			"What a Docker cleanup would reclaim on a host — stopped containers, unused images, unused volumes and build cache — without deleting anything.",
		inputSchema: {
			type: "object",
			properties: {
				serverId: {
					type: "string",
					description:
						"Remote server to check. Omit for the Dokploy host itself.",
				},
			},
		},
		run: async (caller, args) =>
			caller.settings.getPrunePreview({ serverId: str(args.serverId) }),
	},
	{
		name: "list_servers",
		description:
			"Registered remote servers with their connection details and how many services each hosts.",
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => caller.server.all(),
	},
];

// The read-only tools above plus the fork's, which also change things.
TOOLS.push(
	...ABHASH_TOOLS,
	...CICD_TOOLS,
	...SECURITY_TOOLS,
	...SCALE_TOOLS,
	...RENAME_TOOLS,
	...BLUE_GREEN_TOOLS,
	...DEPLOY_TOOLS,
	...UPKEEP_TOOLS,
	...SERVICE_TOOLS,
	...RESOURCE_TOOLS,
);
for (const tool of TOOLS) {
	tool.annotations ??= { readOnlyHint: true };
}

export const TOOLS_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));
