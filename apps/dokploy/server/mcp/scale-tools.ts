import type { McpTool } from "./tools";

const str = (value: unknown, name: string) => {
	if (typeof value !== "string" || !value) {
		throw new Error(`\`${name}\` is required and must be a string`);
	}
	return value;
};

const serverArg = (value: unknown) =>
	value === "dokploy" ? null : str(value, "serverId");

const ENGINES = ["postgres", "mysql", "mariadb", "mongo", "redis"] as const;
type Engine = (typeof ENGINES)[number];

const engineArg = (value: unknown, allowed: readonly string[] = ENGINES) => {
	if (typeof value !== "string" || !allowed.includes(value)) {
		throw new Error(`\`engine\` must be one of ${allowed.join(", ")}`);
	}
	return value as Engine;
};

const int = (value: unknown, name: string) => {
	if (typeof value !== "number" || !Number.isInteger(value)) {
		throw new Error(`\`${name}\` must be a whole number`);
	}
	return value;
};

export const SCALE_TOOLS: McpTool[] = [
	{
		name: "database_pool",
		description:
			"Servers that can hold databases: which are in the database pool, the databases on each, free disk and memory, open Postgres connections, and the server the next new database will land on.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				fresh: {
					type: "boolean",
					description:
						"Measure disk and memory now instead of using the last reading.",
				},
			},
		},
		run: (caller, args) => caller.scale.pool({ fresh: args.fresh === true }),
	},
	{
		name: "set_database_pool",
		description:
			"Add a server to the database pool or take it out. New databases go to the pool member with the most room. Nothing running moves.",
		annotations: { idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				serverId: { type: "string" },
				inPool: { type: "boolean" },
			},
			required: ["serverId", "inPool"],
		},
		run: (caller, args) =>
			caller.scale.setPool({
				serverId: str(args.serverId, "serverId"),
				inPool: args.inPool === true,
			}),
	},
	{
		name: "plan_database_move",
		description:
			"How a database would move to another server: the method (Postgres copies while running and freezes writes only for the final copy; other engines stop, copy and start), the steps, the expected downtime and warnings. Pass dokploy as targetServerId for the Dokploy server.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				engine: { type: "string", enum: [...ENGINES] },
				databaseId: { type: "string" },
				targetServerId: { type: "string" },
			},
			required: ["engine", "databaseId", "targetServerId"],
		},
		run: (caller, args) =>
			caller.scale.movePreview({
				engine: engineArg(args.engine),
				databaseId: str(args.databaseId, "databaseId"),
				targetServerId: serverArg(args.targetServerId),
			}),
	},
	{
		name: "move_database",
		description:
			"Move a database to another server. Destructive: the database is unavailable during the final switch (Postgres) or the whole copy (other engines). Follow it with get_database_move, then database_followers to point apps at the new address.",
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				engine: { type: "string", enum: [...ENGINES] },
				databaseId: { type: "string" },
				targetServerId: { type: "string" },
			},
			required: ["engine", "databaseId", "targetServerId"],
		},
		run: (caller, args) =>
			caller.scale.move({
				engine: engineArg(args.engine),
				databaseId: str(args.databaseId, "databaseId"),
				targetServerId: serverArg(args.targetServerId),
			}),
	},
	{
		name: "get_database_move",
		description:
			"The latest move of a database: each step with its time, the measured downtime in milliseconds, and the error if it failed.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: { databaseId: { type: "string" } },
			required: ["databaseId"],
		},
		run: (caller, args) =>
			caller.scale.moveStatus({
				databaseId: str(args.databaseId, "databaseId"),
			}),
	},
	{
		name: "database_followers",
		description:
			"Apps and compose stacks whose env names a database's internal host, with the address each would switch to after a move.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				engine: { type: "string", enum: [...ENGINES] },
				databaseId: { type: "string" },
			},
			required: ["engine", "databaseId"],
		},
		run: (caller, args) =>
			caller.scale.followPlan({
				engine: engineArg(args.engine),
				databaseId: str(args.databaseId, "databaseId"),
			}),
	},
	{
		name: "update_database_followers",
		description:
			"Rewrite the database address in the env of the given services and redeploy them one at a time. Destructive: each service restarts.",
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				engine: { type: "string", enum: [...ENGINES] },
				databaseId: { type: "string" },
				services: {
					type: "array",
					items: {
						type: "object",
						properties: {
							serviceType: { type: "string", enum: ["application", "compose"] },
							serviceId: { type: "string" },
						},
						required: ["serviceType", "serviceId"],
					},
				},
			},
			required: ["engine", "databaseId", "services"],
		},
		run: (caller, args) =>
			caller.scale.followApply({
				engine: engineArg(args.engine),
				databaseId: str(args.databaseId, "databaseId"),
				services: (Array.isArray(args.services) ? args.services : []).map(
					(service: { serviceType?: unknown; serviceId?: unknown }) => ({
						serviceType:
							service.serviceType === "compose" ? "compose" : "application",
						serviceId: str(service.serviceId, "serviceId"),
					}),
				),
			}),
	},
	{
		name: "list_database_replicas",
		description:
			"Read replicas of a Postgres or Redis database, with the server each runs on, its state and its lag in seconds.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				engine: { type: "string", enum: ["postgres", "redis"] },
				databaseId: { type: "string" },
			},
			required: ["engine", "databaseId"],
		},
		run: (caller, args) =>
			caller.scale.replicas({
				engine: engineArg(args.engine, ["postgres", "redis"]) as
					| "postgres"
					| "redis",
				primaryId: str(args.databaseId, "databaseId"),
			}),
	},
	{
		name: "create_database_replica",
		description:
			"Start a streaming read replica of a Postgres or Redis database on a server. Across servers the database needs an external port.",
		annotations: { idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				engine: { type: "string", enum: ["postgres", "redis"] },
				databaseId: { type: "string" },
				serverId: { type: "string", description: 'Server id, or "dokploy".' },
			},
			required: ["engine", "databaseId", "serverId"],
		},
		run: (caller, args) =>
			caller.scale.createReplica({
				engine: engineArg(args.engine, ["postgres", "redis"]) as
					| "postgres"
					| "redis",
				primaryId: str(args.databaseId, "databaseId"),
				serverId: serverArg(args.serverId),
			}),
	},
	{
		name: "promote_database_replica",
		description:
			"Promote a replica to a database that accepts writes. Destructive and one-way: it stops following the primary, and apps keep using the primary until pointed at it.",
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: { replicaId: { type: "string" } },
			required: ["replicaId"],
		},
		run: (caller, args) =>
			caller.scale.promoteReplica({
				replicaId: str(args.replicaId, "replicaId"),
			}),
	},
	{
		name: "get_autoscale",
		description:
			"An app's autoscaling settings, its recent scaling decisions, and how its replicas can spread over the cluster's nodes.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: { applicationId: { type: "string" } },
			required: ["applicationId"],
		},
		run: (caller, args) =>
			caller.scale.autoscale({
				applicationId: str(args.applicationId, "applicationId"),
			}),
	},
	{
		name: "set_autoscale",
		description:
			"Turn autoscaling on or off for an app: replicas between min and max, scaled when average CPU (percent of one core) or memory (percent of the limit) passes its target, with a cool-down between changes. Needs background jobs turned on.",
		annotations: { idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				applicationId: { type: "string" },
				enabled: { type: "boolean" },
				minReplicas: { type: "number" },
				maxReplicas: { type: "number" },
				cpuTarget: { type: "number" },
				memoryTarget: { type: "number" },
				cooldownSeconds: { type: "number" },
			},
			required: ["applicationId", "enabled", "minReplicas", "maxReplicas"],
		},
		run: (caller, args) =>
			caller.scale.saveAutoscale({
				applicationId: str(args.applicationId, "applicationId"),
				enabled: args.enabled === true,
				minReplicas: int(args.minReplicas, "minReplicas"),
				maxReplicas: int(args.maxReplicas, "maxReplicas"),
				cpuTarget:
					typeof args.cpuTarget === "number"
						? int(args.cpuTarget, "cpuTarget")
						: null,
				memoryTarget:
					typeof args.memoryTarget === "number"
						? int(args.memoryTarget, "memoryTarget")
						: null,
				cooldownSeconds:
					typeof args.cooldownSeconds === "number"
						? int(args.cooldownSeconds, "cooldownSeconds")
						: 300,
			}),
	},
	{
		name: "scale_app",
		description:
			"Set an app's replica count now, through Swarm's rolling update. Destructive when scaling down: containers stop.",
		annotations: { destructiveHint: true, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				applicationId: { type: "string" },
				replicas: { type: "number" },
			},
			required: ["applicationId", "replicas"],
		},
		run: (caller, args) =>
			caller.scale.scaleNow({
				applicationId: str(args.applicationId, "applicationId"),
				replicas: int(args.replicas, "replicas"),
			}),
	},
];
