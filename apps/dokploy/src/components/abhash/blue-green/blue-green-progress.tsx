import {
	Check,
	CircleX,
	ExternalLink,
	Loader2,
	Minus,
	Pause,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { ReadOnlyNote } from "~/components/shared/read-only";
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
import { usePermissions } from "~/hooks/use-permissions";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import {
	EventList,
	StepDecisions,
	type TimelinePoint,
	TrafficSplitChart,
} from "./rollout-timeline";

type Status = RouterOutputs["blueGreen"]["status"];
type Run = NonNullable<Status["run"]>;
type StepState = "done" | "current" | "paused" | "todo" | "failed" | "skipped";

const ACTIVE = [
	"starting",
	"checking",
	"waiting",
	"canary",
	"switched",
	"finishing",
];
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

/** Build, start, health, one step per weight below 100, then finished. */
export const canaryStepStates = (
	run: Pick<Run, "phase" | "canaryStep" | "canaryPaused" | "points">,
	weights: number[],
): StepState[] => {
	const total = 3 + weights.length + 1;
	const states: StepState[] = Array.from({ length: total }, () => "todo");
	const stepped = run.points.length > 0;
	const at: Record<string, number> = {
		starting: 1,
		checking: 2,
		canary: 3 + run.canaryStep,
		finishing: total - 1,
		finished: total - 1,
	};
	let stop = at[run.phase];
	if (stop === undefined) stop = stepped ? 3 + run.canaryStep : 2;
	for (let i = 0; i < stop; i++) states[i] = "done";
	states[stop] =
		run.phase === "finished"
			? "done"
			: run.phase === "failed"
				? "failed"
				: run.phase === "cancelled" || run.phase === "switched_back"
					? "skipped"
					: run.phase === "canary" && run.canaryPaused
						? "paused"
						: "current";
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
	if (state === "paused") {
		return (
			<span className="grid size-6 place-items-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
				<Pause className="size-3.5" aria-hidden />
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
	canary: { label: "Canary", variant: "blue" },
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
	const { data: permissions } = usePermissions();
	const canDeploy = !!permissions?.deployment.create;
	const { data } = api.blueGreen.status.useQuery(
		{ applicationId },
		{
			refetchInterval: (query) =>
				ACTIVE.includes(query.state.data?.run?.phase ?? "") ? 3000 : 30_000,
		},
	);
	const [now, setNow] = useState(() => Date.now());
	const keeping =
		(data?.run?.phase === "switched" && !!data.run.keepUntil) ||
		(data?.run?.phase === "canary" && !data.run.canaryPaused);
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
	const pause = api.blueGreen.pause.useMutation({
		onSuccess: onDone("Paused. The traffic split stays as it is."),
		onError,
	});
	const resume = api.blueGreen.resume.useMutation({
		onSuccess: onDone("Resumed"),
		onError,
	});
	const promote = api.blueGreen.promote.useMutation({
		onSuccess: onDone("Promoted. The new version takes all traffic."),
		onError,
	});
	const abort = api.blueGreen.abort.useMutation({
		onSuccess: onDone("Aborted. All traffic is back on the live copy."),
		onError,
	});

	const run = data?.run;
	if (!data || !run) return null;
	const active = ACTIVE.includes(run.phase);
	const endedAt = new Date(
		run.finishedAt ?? run.events.at(-1)?.at ?? run.startedAt ?? 0,
	).getTime();
	if (!active && Date.now() - endedAt > RECENT_MS) return null;

	const serverSkew = Date.now() - new Date(data.now).getTime();
	if (run.strategy === "canary") {
		const weights = run.canarySteps.filter((w) => w < 100);
		const states = canaryStepStates(run, weights);
		const labels = [
			"Build",
			"Start new copy",
			"Health check",
			...weights.map((w) => `${w}% of traffic`),
			"Finished",
		];
		const due = run.stepStartedAt
			? new Date(run.stepStartedAt).getTime() +
				run.canaryStepMinutes * 60_000 +
				serverSkew -
				now
			: null;
		const badge = run.canaryPaused
			? { label: "Paused", variant: "yellow" as const }
			: (PHASE_BADGE[run.phase] ?? PHASE_BADGE.cancelled);
		const points = run.points as TimelinePoint[];
		const next = data.nextService.name;
		return (
			<Card span={12}>
				<CardHeader>
					<CardTitle className="flex items-center gap-2">
						Canary deploy
						{badge && <Badge variant={badge.variant}>{badge.label}</Badge>}
					</CardTitle>
					<CardDescription>
						{run.message ??
							"The new version takes a growing share of traffic while its errors and latency are checked."}
					</CardDescription>
					{!canDeploy && <ReadOnlyNote />}
					{canDeploy && (
						<CardAction className="flex flex-wrap gap-2">
							{run.phase === "canary" &&
								(run.canaryPaused ? (
									<DialogAction
										title="Resume the canary?"
										type="default"
										description={`The ${run.canaryWeight}% step starts over. When it passes, more traffic moves to ${next}.`}
										onClick={() => resume.mutate({ applicationId })}
									>
										<Button variant="outline" isLoading={resume.isPending}>
											Resume
										</Button>
									</DialogAction>
								) : (
									<Button
										variant="outline"
										isLoading={pause.isPending}
										onClick={() => pause.mutate({ applicationId })}
									>
										Pause
									</Button>
								))}
							{run.phase === "canary" && (
								<>
									<DialogAction
										title="Promote now?"
										type="default"
										description={`All traffic moves to ${next} without the remaining checks. The app's usual service then takes the new version and ${next} is removed.`}
										onClick={() => promote.mutate({ applicationId })}
									>
										<Button isLoading={promote.isPending}>Promote now</Button>
									</DialogAction>
									<DialogAction
										title="Abort the canary?"
										description={`All traffic goes back to the live copy in one change. ${next} is then stopped and removed after the drain time.`}
										onClick={() => abort.mutate({ applicationId })}
									>
										<Button variant="ghost" isLoading={abort.isPending}>
											Abort
										</Button>
									</DialogAction>
								</>
							)}
							{["starting", "checking"].includes(run.phase) && (
								<DialogAction
									title="Cancel this deploy?"
									description={`${next} is stopped and removed. The live version keeps serving and nothing else changes.`}
									onClick={() => cancel.mutate({ applicationId })}
								>
									<Button variant="ghost" isLoading={cancel.isPending}>
										Cancel
									</Button>
								</DialogAction>
							)}
						</CardAction>
					)}
				</CardHeader>
				<CardContent className="flex flex-col gap-5">
					<ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
						{labels.map((label, index) => (
							<li
								key={label}
								className={cn(
									"flex items-center gap-2.5 rounded-lg border border-border/60 px-3 py-2.5 text-[13px] transition-colors duration-200",
									states[index] === "current" &&
										"border-blue-500/40 bg-blue-500/5",
									states[index] === "paused" &&
										"border-amber-500/40 bg-amber-500/5",
									states[index] === "failed" &&
										"border-destructive/40 bg-destructive/5",
									(states[index] === "todo" || states[index] === "skipped") &&
										"text-muted-foreground",
								)}
							>
								<StepIcon state={states[index] ?? "todo"} />
								<span className="min-w-0 tabular-nums">{label}</span>
							</li>
						))}
					</ol>
					<div className="grid gap-3 sm:grid-cols-3">
						<div className="flex flex-col gap-0.5 rounded-lg bg-muted/40 px-3 py-2.5">
							<span className="text-xs text-muted-foreground">
								Traffic on new copy
							</span>
							<span className="text-sm font-medium tabular-nums">
								{run.phase === "canary"
									? `${run.canaryWeight}%`
									: run.active === "next"
										? "100%"
										: "0%"}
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
							<span className="text-xs text-muted-foreground">Next check</span>
							<span className="text-sm font-medium tabular-nums">
								{run.phase !== "canary"
									? "-"
									: run.canaryPaused
										? "Paused"
										: due !== null
											? `in ${clock(due)}`
											: "-"}
							</span>
						</div>
					</div>
					{points.length > 0 && (
						<div className="grid gap-4 border-t border-border/60 pt-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
							<TrafficSplitChart
								points={points}
								until={
									ACTIVE.includes(run.phase)
										? now - serverSkew
										: new Date(run.finishedAt ?? Date.now()).getTime()
								}
							/>
							<StepDecisions points={points} />
						</div>
					)}
					{run.events.length > 0 && (
						<div className="border-t border-border/60 pt-4">
							<EventList events={run.events.slice(-5)} />
						</div>
					)}
				</CardContent>
			</Card>
		);
	}
	const ask = data.settings.askBeforeSwitch;
	const states = stepStates(run, ask);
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
				{!canDeploy && <ReadOnlyNote />}
				{canDeploy && (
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
				)}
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
