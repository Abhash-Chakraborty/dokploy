import { Link, useNavigate } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import {
	ArrowLeft,
	Ban,
	Boxes,
	ClipboardCopy,
	ExternalLink,
	FileWarning,
	GitBranch,
	GitCommitHorizontal,
	GitCompare,
	GitPullRequest,
	Layers,
	Loader2,
	RotateCcw,
	SearchX,
	SquareTerminal,
	TriangleAlert,
} from "lucide-react";
import {
	lazy,
	type ReactNode,
	Suspense,
	useEffect,
	useMemo,
	useState,
} from "react";
import { toast } from "sonner";
import { CiRunGraph } from "~/components/abhash/ci/ci-graph";
import { CiLogViewer } from "~/components/abhash/ci/ci-log-viewer";
import { CiJobSteps, type StepFocus } from "~/components/abhash/ci/ci-steps";
import {
	CiStatusIcon,
	Elapsed,
	formatSeconds,
	OUTCOME,
	outcomeOf,
	RUNNER_LABEL,
	repoUrl,
	runRefOf,
	shortSha,
	triggerLabel,
} from "~/components/abhash/ci/ci-ui";
import {
	Stat,
	StatStrip,
	StatStripSkeleton,
} from "~/components/dashboard/analytics/observe-ui";
import { Bento, EmptyState, Tile } from "~/components/shared/layout";
import { PageContainer } from "~/components/shared/page-header";
import { TileSkeleton } from "~/components/shared/skeletons";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import { usePermissions } from "~/hooks/use-permissions";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { useRefreshInterval } from "~/utils/hooks/use-platform-defaults";

const DockerTerminal = lazy(() =>
	import("~/components/dashboard/docker/terminal/docker-terminal").then(
		(e) => ({ default: e.DockerTerminal }),
	),
);

type Run = RouterOutputs["ciRuns"]["run"];
type Job = Run["jobs"][number];

const Lines = ({
	lines,
	className,
}: {
	lines: string[];
	className?: string;
}) => (
	<pre
		className={cn(
			"max-h-80 overflow-auto rounded-lg border border-border/60 bg-muted/20 p-3 font-mono text-xs leading-5 whitespace-pre-wrap",
			className,
		)}
	>
		{lines.join("\n")}
	</pre>
);

const CompareTile = ({ job }: { job: Job }) => {
	const [open, setOpen] = useState(false);
	const { data, isPending } = api.ciRuns.compare.useQuery(
		{ id: job.id },
		{ enabled: open },
	);
	return (
		<Tile
			span={12}
			title="Compare with last pass"
			description="What changed since the last green run of this job on this branch, or on the default branch."
			actions={
				<Button
					variant="outline"
					size="sm"
					onClick={() => setOpen((o) => !o)}
					data-agent-id="ci:toggle-logs"
				>
					<GitCompare className="size-4" />
					{open ? "Hide" : "Compare"}
				</Button>
			}
		>
			{!open ? null : isPending ? (
				<TileSkeleton span={12} lines={4} className="border-0 p-0" />
			) : !data ? (
				<EmptyState
					icon={SearchX}
					title="No earlier pass to compare with"
					description="This job hasn't succeeded on this branch or the default branch since Dokploy started recording."
					className="border-0 p-0"
				/>
			) : (
				<div className="flex flex-col gap-3">
					<p className="text-[13px] text-muted-foreground">
						Against{" "}
						<Link
							to="/dashboard/ci/jobs/$jobId"
							params={{ jobId: data.base.id }}
							className="font-mono text-foreground hover:underline"
						>
							{shortSha(data.base.headSha)}
						</Link>{" "}
						on {data.base.branch},{" "}
						{data.base.completedAt &&
							formatDistanceToNow(new Date(data.base.completedAt), {
								addSuffix: true,
							})}
					</p>
					<ul className="flex flex-col divide-y divide-border/50 text-[13px]">
						{data.steps.map((s) => {
							const changed = s.now !== s.before;
							const slower = (s.deltaSeconds ?? 0) >= 30;
							return (
								<li
									key={s.name}
									className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 py-1.5"
								>
									<span className="truncate">{s.name}</span>
									<span
										className={cn(
											"text-muted-foreground",
											changed && "font-medium text-status-failed",
										)}
									>
										{s.before ?? "new"} → {s.now ?? "?"}
									</span>
									<span
										className={cn(
											"w-28 text-right text-muted-foreground tabular-nums",
											slower && "text-status-restarting",
										)}
									>
										{formatSeconds(s.beforeSeconds)} →{" "}
										{formatSeconds(s.nowSeconds)}
									</span>
								</li>
							);
						})}
					</ul>
					{data.newErrors.length > 0 ? (
						<div className="flex flex-col gap-1">
							<span className="text-[13px] font-medium">
								Error lines new in this run
							</span>
							<Lines lines={data.newErrors} />
						</div>
					) : (
						<p className="text-[13px] text-muted-foreground">
							No error lines that weren't already in the passing run.
						</p>
					)}
				</div>
			)}
		</Tile>
	);
};

// Cancel, re-run and explain need deployment:create, as the router checks.
const useCanActOnRuns = () => !!usePermissions().data?.deployment.create;

const Rerun = ({ job }: { job: Job }) => {
	const canAct = useCanActOnRuns();
	const { data: access } = api.ciRuns.rerunAccess.useQuery(
		{ id: job.id },
		{ enabled: canAct },
	);
	const rerun = api.ciRuns.rerun.useMutation({
		onSuccess: () => toast.success("GitHub is re-running the failed jobs"),
		onError: (error) => toast.error(error.message),
	});
	if (!canAct) return null;
	if (access && !access.allowed && access.missing)
		return (
			<span className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
				To re-run from here, approve {access.missing}: read and write for the
				GitHub App.
				{access.appUrl && (
					<a
						href={access.appUrl}
						target="_blank"
						rel="noreferrer"
						className="inline-flex items-center gap-1 text-primary hover:underline"
					>
						Open app <ExternalLink className="size-3" />
					</a>
				)}
			</span>
		);
	return (
		<AlertDialog>
			<AlertDialogTrigger asChild>
				<Button
					size="sm"
					disabled={!access?.allowed || rerun.isPending}
					data-agent-id="ci:rerun"
				>
					{rerun.isPending ? (
						<Loader2 className="size-4 animate-spin" />
					) : (
						<RotateCcw className="size-4" />
					)}
					Re-run failed jobs
				</Button>
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Re-run the failed jobs?</AlertDialogTitle>
					<AlertDialogDescription>
						GitHub starts a new attempt of run #{job.runId} in {job.repo} for
						every job that failed or was cancelled. Jobs that passed are kept.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<Button
						onClick={() => rerun.mutate({ id: job.id })}
						data-agent-id="ci:rerun-confirm"
					>
						Re-run failed jobs
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

const DebugTile = ({ job }: { job: Job }) => {
	const utils = api.useUtils();
	const githubJobId = String(job.jobId);
	const { data: debug } = api.ci.debugState.useQuery(
		{ jobId: githubJobId },
		{ retry: false, refetchInterval: 30_000 },
	);
	const release = api.ci.releaseKept.useMutation({
		onSuccess: async () => {
			toast.success("Workspace removed");
			await utils.ci.debugState.invalidate({ jobId: githubJobId });
		},
		onError: (error) => toast.error(error.message),
	});
	const [open, setOpen] = useState(false);
	if (!debug?.container || !debug.keptUntil) return null;
	const until = new Date(debug.keptUntil);
	return (
		<Tile
			span={12}
			title={
				<span className="flex items-center gap-2">
					<SquareTerminal className="size-4 text-status-failed" />
					Debug this failure
				</span>
			}
			description={`The workspace stays on ${debug.serverName ?? "the server"} until ${until.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. The shell has the checkout and the job's own Docker daemon.`}
			actions={
				<div className="flex flex-wrap items-center gap-2">
					<Button
						size="sm"
						onClick={() => setOpen(true)}
						data-agent-id="ci:debug-terminal"
					>
						<SquareTerminal className="size-4" />
						Open terminal
					</Button>
					<AlertDialog>
						<AlertDialogTrigger asChild>
							<Button
								variant="outline"
								size="sm"
								disabled={release.isPending}
								data-agent-id="ci:debug-release"
							>
								{release.isPending && (
									<Loader2 className="size-4 animate-spin" />
								)}
								Release now
							</Button>
						</AlertDialogTrigger>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>Release the workspace?</AlertDialogTitle>
								<AlertDialogDescription>
									This stops and removes the debug shell and the job's Docker
									daemon on {debug.serverName ?? "the server"}, and deletes the
									checkout. Open terminals close.
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogCancel>Cancel</AlertDialogCancel>
								<Button
									variant="destructive"
									onClick={() => release.mutate({ jobId: githubJobId })}
								>
									Release now
								</Button>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
				</div>
			}
		>
			<ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-2 text-[13px]">
				<li className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
					<span className="block font-medium">Checkout</span>
					<code className="font-mono text-muted-foreground">
						/home/runner/_work
					</code>
				</li>
				<li className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
					<span className="block font-medium">Containers the job left</span>
					<code className="font-mono text-muted-foreground">docker ps -a</code>
				</li>
				<li className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
					<span className="block font-medium">Removed on its own</span>
					<span className="text-muted-foreground">
						{formatDistanceToNow(until, { addSuffix: true })}
					</span>
				</li>
			</ul>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent
					className="sm:max-w-7xl"
					onEscapeKeyDown={(event) => event.preventDefault()}
				>
					<DialogHeader>
						<DialogTitle>Terminal in {job.jobName ?? "the job"}</DialogTitle>
						<DialogDescription>
							A shell from the runner image, in the failed job's workspace.
						</DialogDescription>
					</DialogHeader>
					<Suspense>
						<DockerTerminal
							id="ci-debug-terminal"
							containerId={debug.container}
							serverId={debug.serverId ?? ""}
						/>
					</Suspense>
				</DialogContent>
			</Dialog>
		</Tile>
	);
};

const Meta = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => (
	<span className="inline-flex min-w-0 items-center gap-1.5">
		{icon}
		{children}
	</span>
);

const CancelRun = ({
	job,
	force = false,
	onDone,
}: {
	job: Job;
	force?: boolean;
	onDone: () => void;
}) => {
	const canAct = useCanActOnRuns();
	const cancel = api.ciRuns.cancel.useMutation({
		onSuccess: (result) => {
			toast.success(
				result.github === "refused"
					? result.marked > 0
						? "Stopped here. GitHub refused to cancel; approve Actions: write for the app"
						: "GitHub refused to cancel. Approve Actions: write for the app, or force stop"
					: "Run cancelled",
			);
			onDone();
		},
		onError: (error) => toast.error(error.message),
	});
	const label = force ? "Force stop" : "Cancel run";
	if (!canAct) return null;
	return (
		<AlertDialog>
			<AlertDialogTrigger asChild>
				<Button
					variant="outline"
					size="sm"
					disabled={cancel.isPending}
					data-agent-id={force ? "ci:force-stop" : "ci:cancel"}
				>
					{cancel.isPending ? (
						<Loader2 className="size-4 animate-spin" />
					) : (
						<Ban className="size-4" />
					)}
					{label}
				</Button>
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{label}?</AlertDialogTitle>
					<AlertDialogDescription>
						GitHub cancels run #{job.runId} in {job.repo}, Dokploy removes the
						runners it started for it, and its open jobs are marked cancelled.
						{force &&
							" Force stop also marks them cancelled when GitHub doesn't answer."}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Keep it</AlertDialogCancel>
					<Button
						variant="destructive"
						onClick={() => cancel.mutate({ id: job.id, force })}
					>
						{label}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

const CopyForAi = ({ runRef }: { runRef: string }) => {
	const utils = api.useUtils();
	const [busy, setBusy] = useState(false);
	return (
		<Button
			variant="outline"
			size="sm"
			disabled={busy}
			data-agent-id="ci:copy-failure"
			onClick={async () => {
				setBusy(true);
				try {
					const report = await utils.ciRuns.failure.fetch({ ref: runRef });
					await navigator.clipboard.writeText(report.markdown);
					toast.success("Failure summary copied as Markdown");
				} catch (error) {
					toast.error(
						error instanceof Error ? error.message : "Couldn't copy it",
					);
				} finally {
					setBusy(false);
				}
			}}
		>
			<ClipboardCopy className="size-4" />
			Copy for AI
		</Button>
	);
};

/** What broke, why, and what to do, above everything else on a failed run. */
const FailureSummary = ({
	job,
	runRef,
	onShow,
}: {
	job: Job;
	runRef: string;
	onShow: (focus: StepFocus) => void;
}) => {
	const utils = api.useUtils();
	const canAct = useCanActOnRuns();
	const explain = api.ciRuns.explain.useMutation({
		onSuccess: () => utils.ciRuns.run.invalidate(),
		onError: (error) => toast.error(error.message),
	});
	const failure = job.failure;
	if (!failure) return null;
	const [top, ...more] = failure.causes ?? [];
	const step = job.steps.find((s) => s.name === failure.failedStep);
	const context = failure.context ?? [];
	const tests = failure.tests;
	return (
		<Tile
			span={12}
			className="border-status-failed/40"
			title={
				<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
					<FileWarning className="size-4 text-status-failed" />
					{failure.title}
					{failure.failedStep && (
						<span className="font-normal text-muted-foreground">
							in “{failure.failedStep}”
						</span>
					)}
					{failure.exitCode !== null && failure.exitCode !== undefined && (
						<Badge
							variant="outline"
							className="h-5 px-1.5 font-mono text-[11px]"
						>
							exit {failure.exitCode}
						</Badge>
					)}
				</span>
			}
			description={top?.detail ?? undefined}
			actions={
				<>
					<CopyForAi runRef={runRef} />
					{canAct && (
						<Button
							variant="outline"
							size="sm"
							disabled={explain.isPending}
							onClick={() => explain.mutate({ id: job.id })}
							data-agent-id="ci:explain"
						>
							{explain.isPending && <Loader2 className="size-4 animate-spin" />}
							{job.explanation ? "Explain again" : "Explain with AI"}
						</Button>
					)}
				</>
			}
		>
			<div className="flex flex-col gap-3 text-[13px]">
				{more.length > 0 && (
					<ul className="flex flex-col gap-1">
						{more.map((c) => (
							<li key={c.id} className="text-muted-foreground">
								<span className="font-medium text-foreground">{c.title}</span>
								{c.detail && `. ${c.detail}`}
							</li>
						))}
					</ul>
				)}
				{tests.length > 0 && (
					<div className="flex flex-col gap-1">
						<span className="font-medium">
							Failing tests
							{failure.testCounts && (
								<span className="ml-2 font-normal text-muted-foreground">
									{failure.testCounts.passed !== null &&
										`${failure.testCounts.passed} pass, `}
									{failure.testCounts.failed} fail
								</span>
							)}
						</span>
						<ul className="flex flex-col gap-0.5 font-mono text-xs">
							{tests.slice(0, 6).map((t) => (
								<li key={t} className="truncate text-status-failed" title={t}>
									{t}
								</li>
							))}
							{tests.length > 6 && (
								<li className="text-muted-foreground">
									and {tests.length - 6} more
								</li>
							)}
						</ul>
					</div>
				)}
				{failure.problems && failure.problems.length > 0 && (
					<ul className="flex flex-col gap-0.5 font-mono text-xs">
						{failure.problems.slice(0, 8).map((p) => (
							<li
								key={`${p.file}:${p.line}:${p.message}`}
								className="truncate"
								title={p.message}
							>
								<span className="text-foreground">
									{p.file}
									{p.line ? `:${p.line}` : ""}
								</span>{" "}
								<span className="text-muted-foreground">{p.message}</span>
							</li>
						))}
					</ul>
				)}
				<p className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-sm">
					<span className="font-medium">Fix: </span>
					{failure.fix ?? failure.hint}
				</p>
				{context.length > 0 && (
					<div className="flex flex-col gap-1">
						<div className="flex items-center justify-between gap-2">
							<span className="font-medium">
								First error
								<span className="ml-2 font-normal text-muted-foreground">
									line {failure.errorLine}
								</span>
							</span>
							{step && (
								<Button
									variant="ghost"
									size="sm"
									onClick={() =>
										onShow({
											step: step.number,
											line: failure.errorLine ?? null,
											at: Date.now(),
										})
									}
								>
									Show in log
								</Button>
							)}
						</div>
						<pre className="max-h-72 overflow-auto rounded-lg border border-border/60 bg-muted/20 py-2 font-mono text-xs leading-5">
							{context.map((l) => (
								<div
									key={l.n}
									className={cn(
										"flex px-2",
										l.n === failure.errorLine &&
											"bg-status-failed/10 text-status-failed",
									)}
								>
									<span className="w-12 shrink-0 pr-3 text-right text-muted-foreground/70 tabular-nums select-none">
										{l.n}
									</span>
									<span className="whitespace-pre-wrap break-all">
										{l.text}
									</span>
								</div>
							))}
						</pre>
					</div>
				)}
				{context.length === 0 && failure.tail.length > 0 && (
					<details>
						<summary className="cursor-pointer font-medium">
							Last {failure.tail.length} lines of the failed step
						</summary>
						<Lines lines={failure.tail} className="mt-2" />
					</details>
				)}
				{job.explanation && (
					<div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-muted/30 p-3 text-sm">
						<p className="flex items-center gap-2 text-[13px] text-muted-foreground">
							<span className="size-1.5 rounded-full bg-teal-500" aria-hidden />
							AI explanation from {job.explanation.model},{" "}
							{formatDistanceToNow(new Date(job.explanation.at), {
								addSuffix: true,
							})}
						</p>
						<p className="font-medium">{job.explanation.summary}</p>
						<p className="text-muted-foreground">{job.explanation.cause}</p>
						{job.explanation.fix.length > 0 && (
							<ol className="ml-4 list-decimal text-[13px]">
								{job.explanation.fix.map((f) => (
									<li key={f}>{f}</li>
								))}
							</ol>
						)}
					</div>
				)}
			</div>
		</Tile>
	);
};

const lineFromHash = () => {
	if (typeof window === "undefined") return null;
	const match = /^#L(\d+)$/.exec(window.location.hash);
	return match ? Number(match[1]) : null;
};

/** The old job address: opens the job's run with that job selected. */
export const CiJobPage = ({ jobId }: { jobId: string }) => (
	<CiRunPage runRef={jobId} jobId={jobId} />
);

export const CiRunPage = ({
	runRef,
	jobId,
}: {
	runRef: string;
	jobId?: string;
}) => {
	const navigate = useNavigate();
	const utils = api.useUtils();
	const refreshMs = useRefreshInterval("liveStatusSeconds");
	const {
		data: run,
		isPending,
		error,
	} = api.ciRuns.run.useQuery(
		{ ref: runRef },
		{
			refetchInterval: (query) => {
				const jobs = query.state.data?.jobs ?? [];
				const settled =
					jobs.length > 0 &&
					jobs.every(
						(j) => j.status === "completed" && j.logState !== "pending",
					);
				return settled ? false : Math.min(refreshMs || 5000, 5000);
			},
		},
	);
	const [picked, setPicked] = useState<string | null>(jobId ?? null);
	const job =
		run?.jobs.find((j) => j.id === picked) ??
		run?.jobs.find((j) => j.id === run.selectedId) ??
		run?.jobs[0];
	const select = (id: string) => {
		setPicked(id);
		if (run)
			void navigate({
				to: "/dashboard/ci/run/$runRef",
				params: { runRef: runRefOf(run) },
				search: { job: id },
				replace: true,
			});
	};

	const done = job?.status === "completed";
	const { data: log, isPending: logPending } = api.ciRuns.logs.useQuery(
		{ id: job?.id ?? "", mode: "all" },
		{ enabled: !!job && done && job.logState === "stored" },
	);
	const { data: detail } = api.ciRuns.get.useQuery(
		{ id: job?.id ?? "" },
		{ enabled: !!job, staleTime: 60_000 },
	);
	const watchLive = !!job && !done && job.runnerKind === "dokploy";
	const { data: live } = api.ciRuns.liveLog.useQuery(
		{ jobId: String(job?.jobId ?? "0") },
		{ enabled: watchLive, refetchInterval: watchLive ? 2_000 : false },
	);
	const liveLines = useMemo(
		() =>
			watchLive && live && live.lines.length > 0
				? live.lines.map((text, i) => ({ n: i + 1, text }))
				: undefined,
		[watchLive, live],
	);
	const [focus, setFocus] = useState<StepFocus | null>(null);
	const [fullLog, setFullLog] = useState(false);
	const [hashLine, setHashLine] = useState<number | null>(null);
	useEffect(() => setHashLine(lineFromHash()), []);
	useEffect(() => {
		if (!hashLine || !log?.sections) return;
		const section = log.sections.find(
			(s) => hashLine >= s.from && hashLine <= s.to,
		);
		if (section)
			setFocus({ step: section.number, line: hashLine, at: Date.now() });
	}, [hashLine, log?.sections]);

	const back = (
		<Button variant="ghost" size="sm" asChild className="-ml-2 self-start">
			<Link to="/dashboard/ci">
				<ArrowLeft className="size-4" />
				CI
			</Link>
		</Button>
	);

	if (error)
		return (
			<PageContainer>
				{back}
				<EmptyState
					icon={SearchX}
					title="This CI run isn't here"
					description={error.message}
				/>
			</PageContainer>
		);

	if (isPending || !run || !job)
		return (
			<PageContainer>
				{back}
				<TileSkeleton span={12} lines={2} />
				<StatStripSkeleton />
				<Bento>
					<TileSkeleton span={12} lines={6} />
					<TileSkeleton span={12} lines={10} />
				</Bento>
			</PageContainer>
		);

	const base = repoUrl({ repo: run.repo, htmlUrl: job.htmlUrl });
	const outcome = run.outcome;
	const jobOutcome = outcomeOf(job);
	const trigger = triggerLabel(run);
	const open = run.jobs.filter((j) => j.status !== "completed");
	const stuck = run.jobs.filter((j) => j.stuck);
	const failedJob = job.failure
		? job
		: run.jobs.find((j) => j.failure && outcomeOf(j) === "failed");
	const passed = run.jobs.filter((j) => j.conclusion === "success").length;
	const stepsDone = job.steps.filter((s) => s.status === "completed").length;
	const refresh = () => void utils.ciRuns.run.invalidate();

	return (
		<PageContainer>
			{back}
			<div className="flex flex-col gap-3 pb-2 sm:flex-row sm:items-start sm:justify-between">
				<div className="flex min-w-0 flex-col gap-1.5">
					<h1 className="flex min-w-0 items-center gap-2 text-2xl leading-8 font-semibold tracking-tight">
						<CiStatusIcon outcome={outcome} className="size-6" />
						<span className="truncate">{run.workflowName ?? "Workflow"}</span>
						<span className="shrink-0 font-mono text-base font-normal text-muted-foreground">
							#{run.number ?? "?"}
						</span>
					</h1>
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
						<Badge
							variant={
								outcome === "failed"
									? "red"
									: outcome === "passed"
										? "green"
										: "outline"
							}
						>
							{OUTCOME[outcome].label}
						</Badge>
						<span className="font-medium text-foreground">{run.repo}</span>
						{trigger && <span>{trigger}</span>}
						{run.branch && (
							<Meta icon={<GitBranch className="size-3.5" />}>
								{run.branch}
							</Meta>
						)}
						{run.headSha && (
							<Meta icon={<GitCommitHorizontal className="size-3.5" />}>
								<a
									href={`${base}/commit/${run.headSha}`}
									target="_blank"
									rel="noreferrer"
									className="font-mono hover:text-foreground hover:underline"
								>
									{shortSha(run.headSha)}
								</a>
							</Meta>
						)}
						{run.prNumber && (
							<Meta icon={<GitPullRequest className="size-3.5" />}>
								<a
									href={`${base}/pull/${run.prNumber}`}
									target="_blank"
									rel="noreferrer"
									className="hover:text-foreground hover:underline"
								>
									#{run.prNumber}
								</a>
							</Meta>
						)}
						{run.actor && <span>by {run.actor}</span>}
						{run.attempts.length > 1 && (
							<span className="inline-flex items-center gap-1">
								Attempt
								{run.attempts.map((a) => (
									<Link
										key={a}
										to="/dashboard/ci/run/$runRef"
										params={{
											runRef: runRefOf({ runId: run.runId, attempt: a }),
										}}
										className={cn(
											"rounded px-1 tabular-nums hover:text-foreground",
											a === run.attempt &&
												"bg-muted font-medium text-foreground",
										)}
									>
										{a}
									</Link>
								))}
							</span>
						)}
						<span>
							{formatDistanceToNow(new Date(run.createdAt), {
								addSuffix: true,
							})}
						</span>
					</div>
				</div>
				<div className="flex shrink-0 flex-wrap items-center gap-2">
					{open.length > 0 && (
						<CancelRun job={open[0] as Job} onDone={refresh} />
					)}
					{outcome === "failed" && <Rerun job={job} />}
					{run.htmlUrl && (
						<Button variant="outline" size="sm" asChild>
							<a href={run.htmlUrl} target="_blank" rel="noreferrer">
								<ExternalLink className="size-4" />
								GitHub
							</a>
						</Button>
					)}
				</div>
			</div>
			<StatStrip>
				<Stat
					label="Duration"
					value={
						run.startedAt ? (
							<Elapsed
								from={run.startedAt}
								to={run.completedAt}
								seconds={run.durationSeconds}
							/>
						) : (
							"—"
						)
					}
					caption={
						run.completedAt
							? `Finished ${formatDistanceToNow(new Date(run.completedAt), { addSuffix: true })}`
							: run.startedAt
								? "Still running"
								: "Not started"
					}
				/>
				<Stat
					label="Queue time"
					value={
						job.startedAt ? (
							formatSeconds(job.queueSeconds)
						) : (
							<Elapsed from={job.createdAt} />
						)
					}
					caption="Until a runner started the job"
				/>
				<Stat
					label="Jobs"
					value={`${passed}/${run.jobs.length}`}
					caption="passed"
				/>
				<Stat
					label="Runner"
					value={RUNNER_LABEL[job.runnerKind ?? "github"] ?? "Runner"}
					caption={job.serverName ?? job.runnerName ?? undefined}
				/>
			</StatStrip>
			<Bento>
				{stuck.map((j) => (
					<Tile
						key={j.id}
						span={12}
						className="border-status-restarting/50"
						title={
							<span className="flex items-center gap-2">
								<TriangleAlert className="size-4 text-status-restarting" />
								{j.jobName ?? "Job"} looks stuck
							</span>
						}
						description={`${j.stuck?.reason}. Waiting since ${formatDistanceToNow(new Date(j.stuck?.since ?? j.createdAt), { addSuffix: false })}.`}
						actions={<CancelRun job={j} force onDone={refresh} />}
					/>
				))}
				{failedJob && (
					<FailureSummary
						job={failedJob}
						runRef={runRef}
						onShow={(f) => {
							select(failedJob.id);
							setFullLog(false);
							setFocus(f);
						}}
					/>
				)}
				{done && jobOutcome === "failed" && job.runnerKind === "dokploy" && (
					<DebugTile job={job} />
				)}
				{run.graph && run.jobs.length > 1 && (
					<Tile
						span={12}
						title="Jobs"
						description={
							run.graph.source === "needs"
								? "Left to right in the order the workflow's needs run them."
								: "Ordered by when each job started."
						}
					>
						<CiRunGraph
							columns={run.graph.columns}
							edges={run.graph.edges}
							jobs={run.jobs}
							selected={job.id}
							onSelect={select}
						/>
					</Tile>
				)}
				<Tile
					span={12}
					title={
						<span className="flex items-center gap-2">
							<CiStatusIcon outcome={jobOutcome} />
							{job.jobName ?? "Job"}
							{liveLines && (
								<span className="relative flex size-2" title="Live">
									<span className="absolute inline-flex size-full animate-ping rounded-full bg-status-deploying opacity-60 motion-reduce:animate-none" />
									<span className="relative inline-flex size-2 rounded-full bg-status-deploying" />
								</span>
							)}
						</span>
					}
					description={
						<span className="tabular-nums">
							{job.steps.length > 0 &&
								`${stepsDone}/${job.steps.length} steps · `}
							{job.startedAt ? (
								<Elapsed
									from={job.startedAt}
									to={job.completedAt}
									seconds={job.durationSeconds}
								/>
							) : (
								"waiting for a runner"
							)}
						</span>
					}
					actions={
						done && job.logState === "stored" ? (
							<Button
								variant="ghost"
								size="sm"
								onClick={() => setFullLog((v) => !v)}
								data-agent-id="ci:toggle-full-log"
							>
								{fullLog ? "By step" : "Full log"}
							</Button>
						) : undefined
					}
				>
					{fullLog ? (
						<CiLogViewer
							lines={log?.lines}
							isLoading={logPending}
							state={job.logState}
							error={job.logError}
							truncated={log?.truncated}
							fileName={`${run.repo.replace("/", "-")}-${job.jobId}.log`}
							focusLine={job.failure?.errorLine ?? null}
						/>
					) : (
						<CiJobSteps
							steps={job.steps}
							sections={log?.sections ?? []}
							lines={log?.lines}
							liveLines={liveLines}
							isLoading={done && job.logState === "stored" && logPending}
							logState={done ? job.logState : "pending"}
							logError={job.logError}
							errorLine={job.failure?.errorLine}
							failedStep={job.failure?.failedStep}
							focus={focus}
							fileName={`${run.repo.replace("/", "-")}-${job.jobId}.log`}
						/>
					)}
				</Tile>
				{done && job.conclusion !== "success" && <CompareTile job={job} />}
				{detail && detail.services.length > 0 && (
					<Tile
						span={12}
						title="Deployed as"
						description="Services built from this repository and branch."
					>
						<ul className="flex flex-wrap gap-2">
							{detail.services.map((s) => (
								<li key={s.id}>
									<Button variant="outline" size="sm" asChild>
										{s.type === "application" ? (
											<Link
												to="/dashboard/project/$projectId/environment/$environmentId/services/application/$applicationId"
												params={{
													projectId: s.projectId,
													environmentId: s.environmentId,
													applicationId: s.id,
												}}
											>
												<Boxes className="size-4" />
												{s.name}
											</Link>
										) : (
											<Link
												to="/dashboard/project/$projectId/environment/$environmentId/services/compose/$composeId"
												params={{
													projectId: s.projectId,
													environmentId: s.environmentId,
													composeId: s.id,
												}}
											>
												<Layers className="size-4" />
												{s.name}
											</Link>
										)}
									</Button>
								</li>
							))}
						</ul>
					</Tile>
				)}
			</Bento>
		</PageContainer>
	);
};
