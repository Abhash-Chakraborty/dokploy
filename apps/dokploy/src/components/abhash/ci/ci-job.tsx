import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import {
	ArrowLeft,
	Boxes,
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
import { CiLogViewer } from "~/components/abhash/ci/ci-log-viewer";
import {
	CiStatusIcon,
	formatSeconds,
	OUTCOME,
	outcomeOf,
	RUNNER_LABEL,
	repoUrl,
	shortSha,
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
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { useRefreshInterval } from "~/utils/hooks/use-platform-defaults";

const DockerTerminal = lazy(() =>
	import("~/components/dashboard/docker/terminal/docker-terminal").then(
		(e) => ({ default: e.DockerTerminal }),
	),
);

type Job = RouterOutputs["ciRuns"]["get"];
type Step = Job["steps"][number];

const stepSeconds = (s: Step) =>
	s.startedAt && s.completedAt
		? Math.max(0, (Date.parse(s.completedAt) - Date.parse(s.startedAt)) / 1000)
		: null;

const STEP_TONE: Record<string, string> = {
	success: "bg-status-running/70",
	failure: "bg-status-failed",
	timed_out: "bg-status-failed",
	cancelled: "bg-status-stopped",
	skipped: "bg-muted-foreground/20",
};

const StepTimeline = ({ job }: { job: Job }) => {
	const timed = job.steps.filter((s) => s.startedAt);
	const start = Math.min(...timed.map((s) => Date.parse(s.startedAt ?? "")));
	const end = Math.max(
		...timed.map((s) => Date.parse(s.completedAt ?? s.startedAt ?? "")),
	);
	const span = Math.max(1, end - start);
	return (
		<Tile
			span={12}
			title="Steps"
			description="Each bar starts and ends where the step did, so the slow step stands out."
		>
			{job.steps.length === 0 ? (
				<p className="text-[13px] text-muted-foreground">
					Steps appear once the job starts.
				</p>
			) : (
				<ol className="flex flex-col gap-1">
					{job.steps.map((step) => {
						const seconds = stepSeconds(step);
						const left = step.startedAt
							? ((Date.parse(step.startedAt) - start) / span) * 100
							: 0;
						const width =
							seconds !== null
								? Math.max(0.6, ((seconds * 1000) / span) * 100)
								: 0;
						const failed =
							step.conclusion === "failure" || step.conclusion === "timed_out";
						return (
							<li
								key={step.number}
								className="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)_4.5rem] items-center gap-3 text-[13px]"
							>
								<span
									className={cn(
										"truncate",
										failed && "font-medium text-status-failed",
										step.conclusion === "skipped" && "text-muted-foreground",
									)}
									title={step.name}
								>
									{step.name}
								</span>
								<span className="relative h-2.5 rounded-full bg-muted/60">
									{seconds !== null && (
										<span
											className={cn(
												"absolute inset-y-0 rounded-full transition-[width] duration-300",
												STEP_TONE[step.conclusion ?? ""] ??
													"animate-pulse bg-status-deploying",
											)}
											style={{ left: `${left}%`, width: `${width}%` }}
										/>
									)}
								</span>
								<span className="text-right text-muted-foreground tabular-nums">
									{seconds === null
										? step.status === "in_progress"
											? "running"
											: "—"
										: formatSeconds(Math.round(seconds))}
								</span>
							</li>
						);
					})}
				</ol>
			)}
		</Tile>
	);
};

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

const FailureCard = ({ job }: { job: Job }) => {
	const utils = api.useUtils();
	const explain = api.ciRuns.explain.useMutation({
		onSuccess: () => utils.ciRuns.get.invalidate({ id: job.id }),
		onError: (error) => toast.error(error.message),
	});
	const failure = job.failure;
	if (!failure) return null;
	return (
		<Tile
			span={12}
			className="border-status-failed/40"
			title={
				<span className="flex items-center gap-2">
					<FileWarning className="size-4 text-status-failed" />
					{failure.title}
					{failure.failedStep && (
						<span className="font-normal text-muted-foreground">
							in “{failure.failedStep}”
						</span>
					)}
				</span>
			}
			description={failure.hint}
			actions={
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
			}
		>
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
			{failure.evidence.length > 0 && (
				<div className="flex flex-col gap-1">
					<span className="text-[13px] font-medium">Why Dokploy thinks so</span>
					<Lines lines={failure.evidence} className="max-h-40" />
				</div>
			)}
			{failure.tests.length > 0 && (
				<div className="flex flex-col gap-1">
					<span className="text-[13px] font-medium">
						Failing tests ({failure.tests.length})
					</span>
					<ul className="flex flex-col gap-0.5 font-mono text-xs">
						{failure.tests.map((t) => (
							<li key={t} className="truncate text-status-failed" title={t}>
								{t}
							</li>
						))}
					</ul>
				</div>
			)}
			{failure.annotations.length > 0 && (
				<div className="flex flex-col gap-1">
					<span className="text-[13px] font-medium">
						Errors GitHub reported
					</span>
					<ul className="flex flex-col gap-1 text-[13px]">
						{failure.annotations.map((a) => (
							<li
								key={a}
								className="rounded-md bg-status-failed/10 px-2 py-1 text-status-failed"
							>
								{a}
							</li>
						))}
					</ul>
				</div>
			)}
			{failure.tail.length > 0 && (
				<details className="group/tail">
					<summary className="cursor-pointer text-[13px] font-medium">
						Last {failure.tail.length} lines of the failed step
					</summary>
					<Lines lines={failure.tail} className="mt-2" />
				</details>
			)}
		</Tile>
	);
};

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

const Rerun = ({ job }: { job: Job }) => {
	const { data: access } = api.ciRuns.rerunAccess.useQuery({ id: job.id });
	const rerun = api.ciRuns.rerun.useMutation({
		onSuccess: () => toast.success("GitHub is re-running the failed jobs"),
		onError: (error) => toast.error(error.message),
	});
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

const lineFromHash = () => {
	if (typeof window === "undefined") return null;
	const match = /^#L(\d+)$/.exec(window.location.hash);
	return match ? Number(match[1]) : null;
};

export const CiJobPage = ({ jobId }: { jobId: string }) => {
	const refreshMs = useRefreshInterval("liveStatusSeconds");
	const {
		data: job,
		isPending,
		error,
	} = api.ciRuns.get.useQuery(
		{ id: jobId },
		{
			refetchInterval: (query) =>
				query.state.data?.status === "completed" &&
				query.state.data.logState !== "pending"
					? false
					: refreshMs,
		},
	);
	const done = job?.status === "completed";
	const { data: log, isPending: logPending } = api.ciRuns.logs.useQuery(
		{ id: jobId, mode: "all" },
		{ enabled: done && job?.logState === "stored" },
	);
	const [focusLine, setFocusLine] = useState<number | null>(null);
	useEffect(() => setFocusLine(lineFromHash()), []);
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
					title="This CI job isn't here"
					description={error.message}
				/>
			</PageContainer>
		);

	if (isPending || !job)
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

	const outcome = outcomeOf(job);
	const base = repoUrl(job);
	const failedSteps = job.steps.filter(
		(s) => s.conclusion === "failure" || s.conclusion === "timed_out",
	).length;

	return (
		<PageContainer>
			{back}
			<div className="flex flex-col gap-3 pb-2 sm:flex-row sm:items-start sm:justify-between">
				<div className="flex min-w-0 flex-col gap-1.5">
					<h1 className="flex min-w-0 items-center gap-2 text-2xl leading-8 font-semibold tracking-tight">
						<CiStatusIcon outcome={outcome} className="size-6" />
						<span className="truncate">
							{job.jobName ?? "Job"}
							<span className="font-normal text-muted-foreground">
								{" "}
								· {job.workflowName}
							</span>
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
						{job.flaky && <Badge variant="orange">Flaky</Badge>}
						{job.runAttempt > 1 && <span>Attempt {job.runAttempt}</span>}
						<span className="font-medium text-foreground">{job.repo}</span>
						{job.branch && (
							<Meta icon={<GitBranch className="size-3.5" />}>
								{job.branch}
							</Meta>
						)}
						{job.headSha && (
							<Meta icon={<GitCommitHorizontal className="size-3.5" />}>
								<a
									href={`${base}/commit/${job.headSha}`}
									target="_blank"
									rel="noreferrer"
									className="font-mono hover:text-foreground hover:underline"
								>
									{shortSha(job.headSha)}
								</a>
							</Meta>
						)}
						{job.prNumber && (
							<Meta icon={<GitPullRequest className="size-3.5" />}>
								<a
									href={`${base}/pull/${job.prNumber}`}
									target="_blank"
									rel="noreferrer"
									className="hover:text-foreground hover:underline"
								>
									#{job.prNumber}
								</a>
							</Meta>
						)}
						{job.actor && <span>by {job.actor}</span>}
						{job.event && <span>on {job.event.replaceAll("_", " ")}</span>}
						<span>
							{formatDistanceToNow(new Date(job.createdAt), {
								addSuffix: true,
							})}
						</span>
					</div>
				</div>
				<div className="flex shrink-0 flex-wrap items-center gap-2">
					{outcome === "failed" && <Rerun job={job} />}
					{job.htmlUrl && (
						<Button variant="outline" size="sm" asChild>
							<a href={job.htmlUrl} target="_blank" rel="noreferrer">
								<ExternalLink className="size-4" />
								Open on GitHub
							</a>
						</Button>
					)}
				</div>
			</div>
			<StatStrip>
				<Stat label="Duration" value={formatSeconds(job.durationSeconds)} />
				<Stat
					label="Queue time"
					value={formatSeconds(job.queueSeconds)}
					caption="Queued until a runner started it"
				/>
				<Stat
					label="Runner"
					value={RUNNER_LABEL[job.runnerKind ?? "github"] ?? "Runner"}
					caption={job.serverName ?? job.runnerName ?? undefined}
				/>
				<Stat
					label="Steps"
					value={job.steps.length}
					caption={
						failedSteps > 0
							? `${failedSteps} failed`
							: done
								? "All finished"
								: "Still running"
					}
				/>
			</StatStrip>
			<Bento>
				<FailureCard job={job} />
				{done && outcome === "failed" && job.runnerKind === "dokploy" && (
					<DebugTile job={job} />
				)}
				<StepTimeline job={job} />
				{done && job.conclusion !== "success" && <CompareTile job={job} />}
				{job.services.length > 0 && (
					<Tile
						span={12}
						title="Deployed as"
						description="Services built from this repository and branch."
					>
						<ul className="flex flex-wrap gap-2">
							{job.services.map((s) => (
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
				<Tile
					span={12}
					title={
						liveLines ? (
							<span className="flex items-center gap-2">
								<span className="relative flex size-2">
									<span className="absolute inline-flex size-full animate-ping rounded-full bg-status-deploying opacity-60 motion-reduce:animate-none" />
									<span className="relative inline-flex size-2 rounded-full bg-status-deploying" />
								</span>
								Live log
							</span>
						) : (
							"Log"
						)
					}
					description={
						liveLines
							? "Straight from the runner while the job runs, masked like the stored log. GitHub's full log replaces it when the job ends."
							: "Copied from GitHub when the job ended. Secrets from Vault, tokens and keys are masked."
					}
				>
					<CiLogViewer
						lines={liveLines ?? log?.lines}
						isLoading={done && job.logState === "stored" && logPending}
						state={liveLines ? "stored" : done ? job.logState : "pending"}
						error={job.logError}
						truncated={log?.truncated}
						fileName={`${job.repo.replace("/", "-")}-${job.jobId}.log`}
						focusLine={focusLine}
					/>
				</Tile>
			</Bento>
		</PageContainer>
	);
};
