import type { McpTool } from "./tools";

const appArg = (value: unknown) => {
	if (typeof value !== "string" || !value) {
		throw new Error("`applicationId` is required and must be a string");
	}
	return { applicationId: value };
};

const applicationInput = {
	type: "object" as const,
	properties: { applicationId: { type: "string" } },
	required: ["applicationId"],
};

export const BLUE_GREEN_TOOLS: McpTool[] = [
	{
		name: "blue_green_status",
		description:
			"An application's blue-green deploy settings and current run: whether it is on, why it can't be turned on, the phase (starting, checking, waiting, switched, finishing, finished, failed), which copy gets traffic, the preview address and when the old copy goes away.",
		annotations: { readOnlyHint: true },
		inputSchema: applicationInput,
		run: (caller, args) => caller.blueGreen.status(appArg(args.applicationId)),
	},
	{
		name: "blue_green_switch",
		description:
			"Move an application's traffic to the new copy that passed its health check and is waiting for approval. The old copy keeps running for the app's keep time so you can switch back.",
		inputSchema: applicationInput,
		run: (caller, args) => caller.blueGreen.switch(appArg(args.applicationId)),
	},
	{
		name: "blue_green_switch_back",
		description:
			"Move an application's traffic back to the old copy right away and remove the new copy. Use it when the new version misbehaves after a switch.",
		annotations: { destructiveHint: true },
		inputSchema: applicationInput,
		run: (caller, args) =>
			caller.blueGreen.switchBack(appArg(args.applicationId)),
	},
	{
		name: "blue_green_finish",
		description:
			"End the keep time now: the app's usual service takes the new version, traffic moves back to it, and the temporary new copy is removed.",
		inputSchema: applicationInput,
		run: (caller, args) => caller.blueGreen.finish(appArg(args.applicationId)),
	},
];
