import type { McpTool } from "./tools";

const KINDS = [
	"application",
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
] as const;
type Kind = (typeof KINDS)[number];

const kindArg = (value: unknown) => {
	if (typeof value !== "string" || !KINDS.includes(value as Kind)) {
		throw new Error(`\`kind\` must be one of ${KINDS.join(", ")}`);
	}
	return value as Kind;
};

const str = (value: unknown, name: string) => {
	if (typeof value !== "string" || !value) {
		throw new Error(`\`${name}\` is required and must be a string`);
	}
	return value;
};

export const UPKEEP_TOOLS: McpTool[] = [
	{
		name: "get_upkeep_report",
		description:
			"Server upkeep per server: disk use and trend, days until the disk is full at the current rate (null when not growing), what grew this week, certificates expiring in 14 days, services stopped for 30+ days, leftover volumes, container log size and services without log limits. Also databases with no good backup in 48 hours, failed restore drills, a pending Dokploy update and how many services could be right-sized.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				fresh: {
					type: "boolean",
					description:
						"Measure now instead of using a report up to 5 minutes old.",
				},
			},
		},
		run: (caller, args) => caller.upkeep.report({ fresh: args.fresh === true }),
	},
	{
		name: "run_recovery_drill",
		description:
			"Restore the latest backup of Dokploy itself into a throwaway Postgres container on the Dokploy host, check the tables and rows, and remove it. The live database is not touched. Runs in the background; follow it with get_recovery_status.",
		annotations: { idempotentHint: false },
		inputSchema: { type: "object", properties: {} },
		run: (caller) => caller.upkeep.runRecoveryDrill(),
	},
	{
		name: "get_recovery_status",
		description:
			"What is backed up (Dokploy itself, each database, volumes), where it goes, when each last ran, which databases have no backup, and the recent recovery drills with their checks.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: (caller) => caller.upkeep.recovery(),
	},
	{
		name: "list_rightsizing",
		description:
			"Services whose memory use over the last 7 days stays under 30% of what they reserve or are capped at, or that have no memory limit, with a suggested size (p95 x 1.5, rounded).",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: (caller) => caller.upkeep.rightsizing(),
	},
	{
		name: "apply_rightsizing",
		description:
			"Set a service's memory reservation to the suggested size and its limit to twice that. Takes effect on the next deploy; a service that needs more memory than the new limit is killed and restarted by Docker.",
		annotations: { destructiveHint: true, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				kind: { type: "string", enum: [...KINDS] },
				id: { type: "string", description: "The application or database id." },
			},
			required: ["kind", "id"],
		},
		run: (caller, args) =>
			caller.upkeep.applyRightsizing({
				kind: kindArg(args.kind),
				id: str(args.id, "id"),
			}),
	},
];
