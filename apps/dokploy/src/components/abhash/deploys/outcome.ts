import { toast } from "sonner";

type Outcome =
	| { status: "queued"; replaced: number; stoppedRunning: boolean }
	| { status: "held"; reason: string }
	| { status: "approval" };

const isOutcome = (value: unknown): value is Outcome =>
	!!value && typeof value === "object" && "status" in value;

/** Toasts what happened to a deploy request: queued, held by a freeze or sent for approval. */
export const toastDeployOutcome = (result: unknown, queuedText: string) => {
	const outcome = isOutcome(result)
		? result
		: result && typeof result === "object" && "outcome" in result
			? (result as { outcome: unknown }).outcome
			: null;
	if (!isOutcome(outcome)) {
		toast.success(queuedText);
		return;
	}
	if (outcome.status === "approval") {
		toast.success("Sent for approval", {
			description: "An owner or admin approves it, then it deploys.",
		});
		return;
	}
	if (outcome.status === "held") {
		toast.warning("Held by a freeze", {
			description: `${outcome.reason}. It waits in the environment's deploy guards.`,
		});
		return;
	}
	const notes = [
		outcome.replaced > 0 &&
			`Replaced ${outcome.replaced} waiting deploy${outcome.replaced === 1 ? "" : "s"}.`,
		outcome.stoppedRunning && "Stopped the build in progress.",
	].filter(Boolean);
	toast.success(
		queuedText,
		notes.length ? { description: notes.join(" ") } : {},
	);
};

export const isFreezeError = (error: unknown) =>
	error instanceof Error && error.message.startsWith("Deploys are frozen");
