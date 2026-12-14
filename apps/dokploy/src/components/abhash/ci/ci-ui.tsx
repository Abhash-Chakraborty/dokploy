import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import {
	CircleCheck,
	CircleDashed,
	CircleSlash,
	CircleX,
	GitBranch,
	Loader2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "~/components/ui/badge";
import { cn } from "~/lib/utils";
import type { RouterOutputs } from "~/utils/api";

export type CiRun = RouterOutputs["ciRuns"]["list"]["runs"][number];

export type CiOutcome =
	"passed" | "failed" | "running" | "queued" | "cancelled";

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);

export const outcomeOf = (run: {
	status: string;
	conclusion: string | null;
}): CiOutcome => {
	if (run.status === "in_progress") return "running";
	if (run.status !== "completed") return "queued";
	if (run.conclusion === "success") return "passed";
	if (run.conclusion && FAILED.has(run.conclusion)) return "failed";
	return "cancelled";
};

export const OUTCOME: Record<
	CiOutcome,
	{ label: string; tone: string; dot: string }
> = {
	passed: {
		label: "Passed",
		tone: "text-status-running",
		dot: "bg-status-running",
	},
	failed: {
		label: "Failed",
		tone: "text-status-failed",
		dot: "bg-status-failed",
	},
	running: {
		label: "Running",
		tone: "text-status-deploying",
		dot: "bg-status-deploying",
	},
	queued: {
		label: "Queued",
		tone: "text-muted-foreground",
		dot: "bg-status-stopped",
	},
	cancelled: {
		label: "Cancelled",
		tone: "text-muted-foreground",
		dot: "bg-status-stopped",
	},
};

export const CiStatusIcon = ({
	outcome,
	className,
}: {
	outcome: CiOutcome;
	className?: string;
}) => {
	const props = {
		className: cn("size-4 shrink-0", OUTCOME[outcome].tone, className),
		"aria-label": OUTCOME[outcome].label,
	};
	switch (outcome) {
		case "passed":
			return <CircleCheck {...props} />;
		case "failed":
			return <CircleX {...props} />;
		case "running":
			return (
				<Loader2 {...props} className={cn(props.className, "animate-spin")} />
			);
		case "queued":
			return <CircleDashed {...props} />;
		default:
			return <CircleSlash {...props} />;
	}
};

export const formatSeconds = (seconds: number | null | undefined) => {
	if (seconds === null || seconds === undefined) return "—";
	if (seconds < 60) return `${seconds}s`;
	const m = Math.floor(seconds / 60);
	const s = seconds % 60;
	if (m < 60) return s ? `${m}m ${s}s` : `${m}m`;
	const h = Math.floor(m / 60);
	return `${h}h ${m % 60}m`;
};

/** The repository's web address, from the job link so GitHub Enterprise works too. */
export const repoUrl = (run: { repo: string; htmlUrl: string | null }) =>
	run.htmlUrl?.split("/actions/")[0] ?? `https://github.com/${run.repo}`;

export const shortSha = (sha: string | null) => (sha ? sha.slice(0, 7) : null);

export const RUNNER_LABEL: Record<string, string> = {
	dokploy: "Dokploy",
	github: "GitHub-hosted",
	"self-hosted": "Self-hosted",
};

export const RUNS_ON_DOKPLOY = "runs-on: [self-hosted, dokploy]";

/** One job as a dense row: status, what ran, how far it got, how long. */
export const CiRunRow = ({
	run,
	compact = false,
}: {
	run: CiRun;
	compact?: boolean;
}) => {
	const outcome = outcomeOf(run);
	const commitUrl = run.headSha && `${repoUrl(run)}/commit/${run.headSha}`;
	const trigger = triggerLabel(run);
	const { done, total, current } = run.progress;
	return (
		<li className="group/row relative flex min-w-0 items-center gap-3 px-1 py-2.5 transition-colors duration-100 hover:bg-muted/30">
			<CiStatusIcon outcome={outcome} />
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<Link
					to="/dashboard/ci/run/$runRef"
					params={{ runRef: runRefOf(run) }}
					search={{ job: run.id }}
					className="flex min-w-0 items-baseline gap-2 text-sm after:absolute after:inset-0 focus-visible:outline-none"
				>
					<span className="truncate">
						{!compact && <span className="font-medium">{run.repo}</span>}
						<span className={cn(!compact && "text-muted-foreground")}>
							{!compact && " · "}
							{[run.workflowName, run.jobName].filter(Boolean).join(" / ")}
						</span>
					</span>
					<span className="shrink-0 font-mono text-xs text-muted-foreground">
						#{run.number ?? "?"}
					</span>
				</Link>
				<span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-muted-foreground">
					{outcome === "failed" && run.failedStep && (
						<span className="truncate font-medium text-status-failed">
							Failed at {run.failedStep}
						</span>
					)}
					{outcome === "running" && total > 0 && (
						<span className="truncate text-foreground">
							Step {Math.min(done + 1, total)}/{total}
							{current && ` · ${current}`}
						</span>
					)}
					{run.stuck && (
						<Badge
							variant="orange"
							className="h-5 px-1.5 text-[11px]"
							title={run.stuck.reason}
						>
							Stuck
						</Badge>
					)}
					{trigger && <span>{trigger}</span>}
					{run.branch && (
						<span className="inline-flex min-w-0 items-center gap-1">
							<GitBranch className="size-3 shrink-0" aria-hidden />
							<span className="truncate">{run.branch}</span>
						</span>
					)}
					{commitUrl && (
						<a
							href={commitUrl}
							target="_blank"
							rel="noreferrer"
							className="relative z-10 font-mono text-xs hover:text-foreground hover:underline"
						>
							{shortSha(run.headSha)}
						</a>
					)}
					{!compact && run.actor && (
						<span className="truncate">{run.actor}</span>
					)}
					{run.flaky && (
						<Badge variant="orange" className="h-5 px-1.5 text-[11px]">
							Flaky
						</Badge>
					)}
				</span>
			</div>
			<div className="hidden shrink-0 flex-col items-end gap-0.5 text-[13px] sm:flex">
				{outcome === "queued" ? (
					<span className={cn(run.stuck && "text-status-restarting")}>
						queued <Elapsed from={run.createdAt} />
					</span>
				) : (
					<Elapsed
						from={run.startedAt}
						to={run.completedAt}
						seconds={run.durationSeconds}
					/>
				)}
				<span className="text-muted-foreground tabular-nums">
					{outcome === "queued"
						? total > 0
							? `${total} steps`
							: ""
						: total > 0
							? `${done}/${total} steps`
							: `queued ${formatSeconds(run.queueSeconds)}`}
				</span>
			</div>
			{!compact && (
				<div className="hidden w-36 shrink-0 flex-col items-end gap-0.5 text-[13px] lg:flex">
					<span className="truncate">
						{run.runnerKind === "dokploy"
							? (run.serverName ?? "Dokploy")
							: RUNNER_LABEL[run.runnerKind ?? "github"]}
					</span>
					<span className="text-muted-foreground">
						{formatDistanceToNow(new Date(run.createdAt), { addSuffix: true })}
					</span>
				</div>
			)}
			{compact && (
				<span className="shrink-0 text-[13px] text-muted-foreground">
					{formatDistanceToNow(new Date(run.createdAt), { addSuffix: true })}
				</span>
			)}
		</li>
	);
};

/** The current time, ticking every second while `active`. */
export const useNow = (active: boolean) => {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!active) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, [active]);
	return now;
};

const toMs = (value: Date | string | null | undefined) =>
	value ? new Date(value).getTime() : null;

/** Seconds between two times; a missing end means "until now". */
export const spanSeconds = (
	from: Date | string | null | undefined,
	to: Date | string | null | undefined,
	now: number,
) => {
	const start = toMs(from);
	if (start === null) return null;
	return Math.max(0, Math.round(((toMs(to) ?? now) - start) / 1000));
};

/** A duration that keeps counting while the thing it measures runs. */
export const Elapsed = ({
	from,
	to,
	seconds,
	className,
}: {
	from: Date | string | null | undefined;
	to?: Date | string | null;
	/** Shown when finished, if known. */
	seconds?: number | null;
	className?: string;
}) => {
	const live = !!from && !to;
	const now = useNow(live);
	const value = live
		? spanSeconds(from, null, now)
		: (seconds ?? spanSeconds(from, to, now));
	return (
		<span className={cn("tabular-nums", className)}>
			{formatSeconds(value)}
		</span>
	);
};

/** How a run started, in a few words. */
export const triggerLabel = (run: {
	event: string | null;
	prNumber: number | null;
}) => {
	if (run.prNumber) return `PR #${run.prNumber}`;
	switch (run.event) {
		case null:
			return null;
		case "push":
			return "push";
		case "workflow_dispatch":
			return "manual";
		case "schedule":
			return "schedule";
		default:
			return run.event.replaceAll("_", " ");
	}
};

/** A step's status as the icon its job would get. */
export const stepOutcome = (step: {
	status: string;
	conclusion: string | null;
}): CiOutcome | "skipped" => {
	if (step.conclusion === "skipped") return "skipped";
	if (step.status === "in_progress") return "running";
	if (step.status !== "completed") return "queued";
	return outcomeOf(step);
};

/** Where the run can be opened: by GitHub run id, with the attempt when not the first. */
export const runRefOf = (run: {
	runId: number;
	runAttempt?: number;
	attempt?: number;
}) => {
	const attempt = run.runAttempt ?? run.attempt ?? 1;
	return attempt > 1 ? `${run.runId}-${attempt}` : String(run.runId);
};
