import { type ActiveFreeze, formatFreezeEnd } from "./freeze";

/**
 * Who asked for a deploy. `person` is someone in the UI or the API; anything
 * else (a push webhook, a registry hook, a template) is `automatic`.
 */
export type DeployRequester =
	| {
			kind: "person";
			userId: string;
			email: string;
			role: string;
	  }
	| { kind: "automatic"; source?: string };

/** `approved` already went through an approval; `override` was let through a freeze by an admin. */
export type DeployPass = "approved" | "override";

export type DeployRoute =
	| { action: "run" }
	| { action: "refuse"; message: string }
	| { action: "hold"; reason: string }
	| { action: "approval" };

export const isApprover = (role: string | undefined) =>
	role === "owner" || role === "admin";

/**
 * Freeze first: nothing gets past a freeze but an override. A person is told
 * no; an automatic deploy waits in the held list. Then approval: owners and
 * admins are the approvers, so their own deploys run.
 */
export const routeDeploy = (input: {
	freeze: ActiveFreeze | null;
	requireApproval: boolean;
	requester: DeployRequester;
	pass?: DeployPass;
}): DeployRoute => {
	if (input.pass === "override") return { action: "run" };
	if (input.freeze) {
		const reason = input.freeze.window.reason.trim() || "Freeze window";
		if (input.requester.kind === "person" && input.pass !== "approved") {
			return {
				action: "refuse",
				message: `Deploys are frozen until ${formatFreezeEnd(input.freeze)}: ${reason}`,
			};
		}
		return { action: "hold", reason };
	}
	if (input.pass === "approved") return { action: "run" };
	if (!input.requireApproval) return { action: "run" };
	if (input.requester.kind === "person" && isApprover(input.requester.role)) {
		return { action: "run" };
	}
	return { action: "approval" };
};
