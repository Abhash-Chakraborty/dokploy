import { Check, CircleX, ExternalLink, Loader2, Minus } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";

type Status = RouterOutputs["blueGreen"]["status"];
type Run = NonNullable<Status["run"]>;
type StepState = "done" | "current" | "todo" | "failed" | "skipped";

const ACTIVE = ["starting", "checking", "waiting", "switched", "finishing"];
const RECENT_MS = 30 * 60_000;

const clock = (ms: number) => {
	const total = Math.max(0, Math.round(ms / 1000));
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
};

const ORDER = [
	"build",
	"start",
	"health",
	"waiting",
	"switched",
	"keeping",
	"finished",
] as const;
type StepId = (typeof ORDER)[number];

const reached: Record<string, StepId> = {
	starting: "start",
	checking: "health",
	waiting: "waiting",
	switched: "keeping",
	finishing: "finished",
	finished: "finished",
	switched_back: "keeping",
};

export const stepStates = (
	run: Pick<Run, "phase" | "switchedAt">,
	askBeforeSwitch: boolean,
): Record<StepId, StepState> => {
	const states = Object.fromEntries(ORDER.map((id) => [id, "todo"])) as Record<
		StepId,
		StepState
	>;
	const stopAt: StepId =
		run.phase === "failed" || run.phase === "cancelled"
			? run.switchedAt
				? "finished"
				: "health"
			: (reached[run.phase] ?? "build");
	for (const id of ORDER) {
		if (id === stopAt) break;
		states[id] = "done";
	}
	states[stopAt] =
		run.phase === "finished"
			? "done"
			: run.phase === "failed"
				? "failed"
				: run.phase === "cancelled" || run.phase === "switched_back"
					? "skipped"
					: "current";
	if (!askBeforeSwitch) states.waiting = "skipped";
	return states;
};

function StepIcon({ state }: { state: StepState }) {
	if (state === "done") {
		return (
			<span className="grid size-6 place-items-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
				<Check className="size-3.5" aria-hidden />
			</span>
		);
	}
	if (state === "current") {
		return (
			<span className="grid size-6 place-items-center rounded-full bg-blue-500/15 text-blue-600 dark:text-blue-400">
				<Loader2 className="size-3.5 animate-spin" aria-hidden />
			</span>
		);
	}
	if (state === "failed") {
		return (
			<span className="grid size-6 place-items-center rounded-full bg-destructive/15 text-destructive">
				<CircleX className="size-3.5" aria-hidden />
			</span>
		);
	}
	return (
		<span className="grid size-6 place-items-center rounded-full bg-muted text-muted-foreground">
			<Minus className="size-3.5" aria-hidden />
		</span>
	);
}

const PHASE_BADGE: Record<
	string,
	{ label: string; variant: "green" | "blue" | "yellow" | "red" | "secondary" }
> = {
	starting: { label: "Starting", variant: "blue" },
	checking: { label: "Checking", variant: "blue" },
	waiting: { label: "Waiting for you", variant: "yellow" },
	switched: { label: "Switched", variant: "green" },
	finishing: { label: "Finishing", variant: "blue" },
	finished: { label: "Finished", variant: "green" },
	switched_back: { label: "Switched back", variant: "secondary" },
	cancelled: { label: "Cancelled", variant: "secondary" },
	failed: { label: "Failed", variant: "red" },
};

export const BlueGreenProgress = ({
	applicationId,
}: {
	applicationId: string;
}) => {
	const utils = api.useUtils();
	const { data } = api.blueGreen.status.useQuery(
		{ applicationId },
		{
			refetchInterval: (query) =>
				ACTIVE.includes(query.state.data?.run?.phase ?? "") ? 3000 : 30_000,
		},
	);
	const [now, setNow] = useState(() => Date.now());
	const keeping = data?.run?.phase === "switched" && !!data.run.keepUntil;
	useEffect(() => {
		if (!keeping) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [keeping]);

	const onDone = (message: string) => async () => {
		toast.success(message);
		await utils.blueGreen.status.invalidate({ applicationId });
	};
	const onError = (error: { message: string }) => toast.error(error.message);
	const switchNow = api.blueGreen.switch.useMutation({
		onSuccess: onDone("Traffic moved to the new copy"),
		onError,
	});
	const switchBack = api.blueGreen.switchBack.useMutation({
		onSuccess: onDone("Back on the old copy"),
		onError,
	});
	const finish = api.blueGreen.finish.useMutation({
		onSuccess: onDone("Finished"),
		onError,
	});
	const cancel = api.blueGreen.cancel.useMutation({
		onSuccess: onDone("Cancelled. The live version kept serving."),
		onError,
	});

	const run = data?.run;
	if (!data || !run) return null;
	const active = ACTIVE.includes(run.phase);
	const endedAt = new Date(
		run.finishedAt ?? run.events.at(-1)?.at ?? run.startedAt ?? 0,
	).getTime();
	if (!active && Date.now() - endedAt > RECENT_MS) return null;

	const ask = data.settings.askBeforeSwitch;
	const states = stepStates(run, ask);
	const serverSkew = Date.now() - new Date(data.now).getTime();
	const remaining = run.keepUntil
		? new Date(run.keepUntil).getTime() + serverSkew - now
		: null;
	const keepLabel =
		run.phase === "switched" && remaining !== null
			? `Keeping old version ${clock(remaining)}`
			: "Keeping old version";
	const labels: Record<StepId, string> = {
		build: "Build",
		start: "Start new copy",
		health: "Health check",
		waiting: "Waiting for you",
		switched: "Switched",
		keeping: run.phase === "switched_back" ? "Switched back" : keepLabel,
		finished: "Finished",
	};
	const badge = PHASE_BADGE[run.phase] ?? PHASE_BADGE.cancelled;
	const previewUrl = run.previewHost ? `http://${run.previewHost}` : null;
	const keepMinutes = data.settings.keepMinutes;

	return (
		<Card span={12}>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					Blue-green deploy
					{badge && <Badge variant={badge.variant}>{badge.label}</Badge>}
				</CardTitle>
				<CardDescription>
					{run.message ??
						"The new version runs next to the old one until traffic moves."}
				</CardDescription>
				<CardAction className="flex flex-wrap gap-2">
					{run.phase === "waiting" && (
						<DialogAction
							title="Switch traffic to the new copy?"
							type="default"
							description={`Every domain of this app moves to ${data.nextService.name}. The old copy keeps running for ${keepMinutes} min so you can switch back.`}
							onClick={() => switchNow.mutate({ applicationId })}
						>
							<Button isLoading={switchNow.isPending}>Switch</Button>
						</DialogAction>
					)}
					{run.phase === "switched" && (
						<>
							<DialogAction
								title="Switch back to the old copy?"
								description={`Traffic returns to the old copy right away. ${data.nextService.name} is then stopped and removed.`}
								onClick={() => switchBack.mutate({ applicationId })}
							>
								<Button variant="outline" isLoading={switchBack.isPending}>
									Switch back
								</Button>
							</DialogAction>
							<DialogAction
								title="Finish now?"
								type="default"
								description={`The old copy is updated to the new version without traffic, traffic moves back to it, and ${data.nextService.name} is stopped and removed. You can't switch back after this.`}
								onClick={() => finish.mutate({ applicationId })}
							>
								<Button isLoading={finish.isPending}>Finish now</Button>
							</DialogAction>
						</>
					)}
					{["starting", "checking", "waiting"].includes(run.phase) && (
						<DialogAction
							title="Cancel this deploy?"
							description={`${data.nextService.name} is stopped and removed. The live version keeps serving and nothing else changes.`}
							onClick={() => cancel.mutate({ applicationId })}
						>
							<Button variant="ghost" isLoading={cancel.isPending}>
								Cancel
							</Button>
						</DialogAction>
					)}
				</CardAction>
			</CardHeader>
			<CardContent className="flex flex-col gap-5">
				<ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-7">
					{ORDER.filter((id) => ask || id !== "waiting").map((id) => (
						<li
							key={id}
							className={cn(
								"flex items-center gap-2.5 rounded-lg border border-border/60 px-3 py-2.5 text-[13px] transition-colors duration-200",
								states[id] === "current" && "border-blue-500/40 bg-blue-500/5",
								states[id] === "failed" &&
									"border-destructive/40 bg-destructive/5",
								(states[id] === "todo" || states[id] === "skipped") &&
									"text-muted-foreground",
							)}
						>
							<StepIcon state={states[id]} />
							<span className="min-w-0 tabular-nums">{labels[id]}</span>
						</li>
					))}
				</ol>
				<div className="grid gap-3 sm:grid-cols-3">
					<div className="flex flex-col gap-0.5 rounded-lg bg-muted/40 px-3 py-2.5">
						<span className="text-xs text-muted-foreground">Traffic on</span>
						<span className="text-sm font-medium">
							{run.active === "next" ? "New copy" : "Old copy"}
						</span>
					</div>
					<div className="flex flex-col gap-0.5 rounded-lg bg-muted/40 px-3 py-2.5">
						<span className="text-xs text-muted-foreground">New copy</span>
						<span className="text-sm font-medium tabular-nums">
							{data.nextService.running > 0
								? `${data.nextService.running} task${data.nextService.running === 1 ? "" : "s"} running`
								: "Not running"}
						</span>
					</div>
					<div className="flex flex-col gap-0.5 rounded-lg bg-muted/40 px-3 py-2.5">
						<span className="text-xs text-muted-foreground">
							{previewUrl ? "Preview" : "Started"}
						</span>
						{previewUrl ? (
							<a
								href={previewUrl}
								target="_blank"
								rel="noreferrer"
								className="inline-flex items-center gap-1 truncate text-sm font-medium text-primary hover:underline"
							>
								{run.previewHost}
								<ExternalLink className="size-3.5 shrink-0" aria-hidden />
							</a>
						) : (
							<span className="text-sm font-medium tabular-nums">
								{run.startedAt
									? new Date(run.startedAt).toLocaleTimeString()
									: "-"}
							</span>
						)}
					</div>
				</div>
				{run.events.length > 0 && (
					<ul className="flex flex-col gap-1.5 border-t border-border/60 pt-4">
						{[...run.events]
							.reverse()
							.slice(0, 5)
							.map((event) => (
								<li
									key={`${event.at}-${event.message}`}
									className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3 text-[13px]"
								>
									<span className="text-muted-foreground tabular-nums">
										{new Date(event.at).toLocaleTimeString()}
									</span>
									<span className="min-w-0 break-words">{event.message}</span>
								</li>
							))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
};
