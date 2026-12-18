import type { McpTool } from "./tools";

const SERVICE_TYPES = [
	"application",
	"compose",
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
	"libsql",
] as const;
type ServiceType = (typeof SERVICE_TYPES)[number];

const str = (value: unknown, name: string) => {
	if (typeof value !== "string" || !value) {
		throw new Error(`\`${name}\` is required and must be a string`);
	}
	return value;
};

const serviceTypeArg = (value: unknown) => {
	if (
		typeof value !== "string" ||
		!(SERVICE_TYPES as readonly string[]).includes(value)
	) {
		throw new Error(
			`\`serviceType\` must be one of ${SERVICE_TYPES.join(", ")}`,
		);
	}
	return value as ServiceType;
};

const target = {
	serviceType: { type: "string", enum: [...SERVICE_TYPES] },
	serviceId: { type: "string" },
	newAppName: {
		type: "string",
		description:
			"Lowercase letters, digits, - and _, at most 63 characters. Usually the service's display name.",
	},
};

export const RENAME_TOOLS: McpTool[] = [
	{
		name: "plan_rename_app",
		description:
			"What renaming a deployed service's app name would do, without changing anything: the steps, the volumes copied (with sizes), other services whose env names it, vault secrets and shared env that still name it, and the expected downtime.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: target,
			required: ["serviceType", "serviceId", "newAppName"],
		},
		run: (caller, args) =>
			caller.rename.plan({
				serviceType: serviceTypeArg(args.serviceType),
				serviceId: str(args.serviceId, "serviceId"),
				newAppName: str(args.newAppName, "newAppName"),
			}),
	},
	{
		name: "rename_app",
		description:
			"Rename a deployed service's app name (its Swarm service, compose project and volumes). Stops the service while volumes are copied (applications without volumes switch with no downtime); old volumes are kept. Run plan_rename_app first and show the plan to the user.",
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				...target,
				updateReferences: {
					type: "boolean",
					description:
						"Rewrite other services' env that names the old host and redeploy them (default true).",
				},
				keepAlias: {
					type: "boolean",
					description:
						"Applications and databases: keep answering to the old name as a network alias (default true).",
				},
			},
			required: ["serviceType", "serviceId", "newAppName"],
		},
		run: (caller, args) =>
			caller.rename.run({
				serviceType: serviceTypeArg(args.serviceType),
				serviceId: str(args.serviceId, "serviceId"),
				newAppName: str(args.newAppName, "newAppName"),
				updateReferences: args.updateReferences !== false,
				keepAlias: args.keepAlias !== false,
			}),
	},
];
