import type { McpTool } from "./tools";

const str = (value: unknown, name: string) => {
	if (typeof value !== "string" || !value) {
		throw new Error(`\`${name}\` is required and must be a string`);
	}
	return value;
};

const serviceTypeArg = (value: unknown) => {
	if (value !== "application" && value !== "compose") {
		throw new Error("`serviceType` must be application or compose");
	}
	return value;
};

export const DEPLOY_TOOLS: McpTool[] = [
	{
		name: "list_deploy_queue",
		description:
			"Deploys building now and waiting, with each waiting deploy's place in line on its server and a rough start estimate from that service's recent build times. A newer deploy of the same service replaces one still waiting.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: (caller) => caller.deploys.queue(),
	},
	{
		name: "promote_image",
		description:
			"Deploy the exact image (by digest) running in one application onto another, usually the same app in another environment, with no build. The target keeps its own variables, domains and deploy settings. Refused when the source image only exists on one server's local Docker. The target environment's freeze windows and approval rule still apply.",
		annotations: { destructiveHint: false, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				sourceApplicationId: { type: "string" },
				targetApplicationId: { type: "string" },
			},
			required: ["sourceApplicationId", "targetApplicationId"],
		},
		run: (caller, args) =>
			caller.deploys.promote({
				sourceApplicationId: str(
					args.sourceApplicationId,
					"sourceApplicationId",
				),
				targetApplicationId: str(
					args.targetApplicationId,
					"targetApplicationId",
				),
			}),
	},
	{
		name: "get_deploy_guards",
		description:
			"An environment's deploy guards: freeze windows, whether deploys need approval, whether a freeze is on now, deploys held by a freeze and deploy requests waiting for approval.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: { environmentId: { type: "string" } },
			required: ["environmentId"],
		},
		run: (caller, args) =>
			caller.deploys.guards({
				environmentId: str(args.environmentId, "environmentId"),
			}),
	},
	{
		name: "set_deploy_guards",
		description:
			"Replace an environment's deploy guards. freezeWindows items are either {id, kind: 'weekly', startDay 0-6 (0 is Sunday), startTime 'HH:MM', endDay, endTime, timeZone (IANA), reason} or {id, kind: 'once', startsAt, endsAt (ISO), reason}. requireApproval makes deploys by members wait for an owner or admin. Owners and admins only.",
		annotations: { idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				environmentId: { type: "string" },
				freezeWindows: { type: "array", items: { type: "object" } },
				requireApproval: { type: "boolean" },
			},
			required: ["environmentId", "freezeWindows", "requireApproval"],
		},
		run: (caller, args) =>
			caller.deploys.setGuards({
				environmentId: str(args.environmentId, "environmentId"),
				freezeWindows: (Array.isArray(args.freezeWindows)
					? args.freezeWindows
					: []) as never,
				requireApproval: args.requireApproval === true,
			}),
	},
	{
		name: "override_freeze",
		description:
			"Deploy an application or compose now even though its environment is in a freeze window. Needs a reason, which goes into the audit log. Owners and admins only.",
		annotations: { destructiveHint: true, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				serviceType: { type: "string", enum: ["application", "compose"] },
				serviceId: { type: "string" },
				reason: { type: "string" },
			},
			required: ["serviceType", "serviceId", "reason"],
		},
		run: (caller, args) =>
			caller.deploys.overrideFreeze({
				serviceType: serviceTypeArg(args.serviceType),
				serviceId: str(args.serviceId, "serviceId"),
				reason: str(args.reason, "reason"),
			}),
	},
];
