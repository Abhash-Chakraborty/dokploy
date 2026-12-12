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
	{
		name: "rollout_status",
		description:
			"An application's deploy strategy (rolling, blue_green or canary), release command and current rollout: phase, the share of traffic on the new copy, whether a canary is paused, and each step's 5xx rate and p95 latency for the live and new copies.",
		annotations: { readOnlyHint: true },
		inputSchema: applicationInput,
		run: (caller, args) => caller.blueGreen.status(appArg(args.applicationId)),
	},
	{
		name: "rollout_pause",
		description:
			"Pause a running canary at its current traffic split. Nothing moves until it is resumed, promoted or aborted.",
		inputSchema: applicationInput,
		run: (caller, args) => caller.blueGreen.pause(appArg(args.applicationId)),
	},
	{
		name: "rollout_resume",
		description:
			"Resume a paused canary. The current step starts over, then the canary carries on through its steps.",
		annotations: { destructiveHint: true },
		inputSchema: applicationInput,
		run: (caller, args) => caller.blueGreen.resume(appArg(args.applicationId)),
	},
	{
		name: "rollout_promote",
		description:
			"Skip a canary's remaining steps: all traffic moves to the new copy, the app's usual service takes the new version, and the temporary copy is removed.",
		annotations: { destructiveHint: true },
		inputSchema: applicationInput,
		run: (caller, args) => caller.blueGreen.promote(appArg(args.applicationId)),
	},
	{
		name: "rollout_abort",
		description:
			"Stop a canary: all traffic goes back to the live copy in one change and the new copy is removed after the drain time.",
		annotations: { destructiveHint: true },
		inputSchema: applicationInput,
		run: (caller, args) => caller.blueGreen.abort(appArg(args.applicationId)),
	},
];
