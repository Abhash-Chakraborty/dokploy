import {
	CI_GRANTS,
	MOVE_GRANTS,
} from "@dokploy/server/services/abhash/github/app-grants";
import {
	ArrowRight,
	Check,
	ChevronDown,
	ExternalLink,
	GitPullRequest,
	KeyRound,
	Loader2,
	RefreshCw,
	Workflow,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AddGithubProvider } from "~/components/dashboard/settings/git/github/add-github-provider";
import { AlertBlock } from "~/components/shared/alert-block";
import { EmptyState, Tile } from "~/components/shared/layout";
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
import { Checkbox } from "~/components/ui/checkbox";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";

type RepoWorkflows = RouterOutputs["ci"]["workflows"][number];
type Job = RepoWorkflows["jobs"][number];
type Grant = RouterOutputs["ci"]["grants"][number];

const GRANT_INFO = new Map<string, { label: string; why: string }>(
	[...CI_GRANTS, ...MOVE_GRANTS].map((g) => [
		g.permission,
		{ label: g.label, why: g.why },
	]),
);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const jobKey = (job: Pick<Job, "path" | "jobId">) => `${job.path}|${job.jobId}`;

const repoSummary = (repo: RepoWorkflows) => {
	if (repo.error) return "Couldn't read the workflows";
	const { jobs, onGithub, onDokploy, movable } = repo.summary;
	if (jobs === 0) return "No workflows";
	const parts = [
		onGithub > 0 ? `${plural(onGithub, "job")} run on GitHub` : null,
		movable > 0 ? `${movable} can move` : null,
		onDokploy > 0 ? `${onDokploy} on Dokploy` : null,
	].filter(Boolean);
	return parts.length > 0
		? parts.join(", ")
		: `${plural(jobs, "job")}, none on GitHub-hosted runners`;
};

const DOT: Record<string, string> = {
	movable: "bg-blue-500",
	dokploy: "bg-emerald-500",
	stays: "bg-muted-foreground/40",
};

const missingFor = (grant: Grant | undefined) =>
	[
		...new Set([
			...(grant?.missing?.permissions ?? []),
			...(grant?.missingMove ?? []),
		]),
	].map((p) => ({
		permission: p,
		...(GRANT_INFO.get(p) ?? { label: p, why: "" }),
	}));

const ApprovalSteps = ({ grant }: { grant: Grant }) => {
	const permissionsUrl = grant.links?.permissions ?? grant.appUrl;
	return (
		<ol className="flex flex-col gap-2 text-[13px]">
			<li className="flex items-start gap-2.5">
				<span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted font-mono text-[11px] tabular-nums">
					1
				</span>
				<span className="min-w-0">
					Add them on the app's permission page, as Read and write, and save.{" "}
					{permissionsUrl && (
						<a
							href={permissionsUrl}
							target="_blank"
							rel="noreferrer"
							className="inline-flex items-center gap-1 text-primary hover:underline"
						>
							Open permissions <ExternalLink className="size-3" />
						</a>
					)}
				</span>
			</li>
			<li className="flex items-start gap-2.5">
				<span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted font-mono text-[11px] tabular-nums">
					2
				</span>
				<span className="min-w-0">
					Accept the new permissions on the installation for {grant.name}.{" "}
					{grant.links?.installation && (
						<a
							href={grant.links.installation}
							target="_blank"
							rel="noreferrer"
							className="inline-flex items-center gap-1 text-primary hover:underline"
						>
							Open installation <ExternalLink className="size-3" />
						</a>
					)}
				</span>
			</li>
			<li className="flex items-start gap-2.5 text-muted-foreground">
				<span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted font-mono text-[11px] tabular-nums">
					3
				</span>
				<span className="min-w-0">
					Come back here. This checks again every 10 seconds and turns green by
					itself.
				</span>
			</li>
		</ol>
	);
};

const anyMissing = (grants: Grant[] | undefined) =>
	!!grants?.some((g) => missingFor(g).length > 0 || g.missing?.event);

/** Grants every installation has to approve, with direct links, rechecked while open. */
export const GithubPermissions = () => {
	const {
		data: grants,
		isPending,
		isFetching,
	} = api.ci.grants.useQuery(undefined, {
		refetchInterval: (query) =>
			anyMissing(query.state.data as Grant[] | undefined) ? 10_000 : false,
		refetchOnWindowFocus: true,
	});
	if (isPending) return <TileSkeleton span={12} lines={4} />;
	const missingCount = (grants ?? []).filter(
		(g) => missingFor(g).length > 0 || g.missing?.event,
	).length;
	return (
		<Tile
			span={12}
			title="GitHub App permissions"
			description={
				!grants || grants.length === 0
					? "Runners, secrets and the pull requests that move jobs all go through a GitHub App."
					: missingCount === 0
						? "Every installation has what CI needs, including Workflows for moving jobs."
						: `${plural(missingCount, "installation")} still ${missingCount === 1 ? "needs" : "need"} permissions. GitHub has no API to add them, so it takes two clicks on GitHub.`
			}
			actions={
				<>
					{isFetching && missingCount > 0 && (
						<span className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
							<Loader2 className="size-3.5 animate-spin" />
							Checking
						</span>
					)}
					<AddGithubProvider
						trigger={
							<Button variant="outline" size="sm">
								<KeyRound className="size-4" />
								Create a new app with everything
							</Button>
						}
					/>
				</>
			}
		>
			{!grants || grants.length === 0 ? (
				<EmptyState
					icon={KeyRound}
					title="No GitHub App connected"
					description="Create one here; it asks for every permission CI and moving jobs need."
					hints={[
						"Create the app on GitHub from the button above.",
						"Install it on the accounts or organizations whose repositories should run on Dokploy.",
						"Point jobs at Dokploy, or move them from Workflows below.",
					]}
					className="border-0 p-0"
				/>
			) : (
				<ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] gap-3">
					{grants.map((grant) => {
						const missing = missingFor(grant);
						const ready =
							!grant.error && missing.length === 0 && !grant.missing?.event;
						return (
							<li
								key={grant.githubId}
								className="t-tile-enter flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 p-3.5"
							>
								<div className="flex min-w-0 items-center gap-2">
									<span className="min-w-0 flex-1 truncate text-sm font-medium">
										{grant.name}
									</span>
									{grant.error ? (
										<Badge variant="orange">Couldn't check</Badge>
									) : ready ? (
										<Badge variant="green">
											<Check className="size-3" />
											Ready
										</Badge>
									) : (
										<Badge variant="red">
											{missing.length + (grant.missing?.event ? 1 : 0)} missing
										</Badge>
									)}
								</div>
								{grant.error && (
									<p className="text-[13px] text-muted-foreground">
										{grant.error}
									</p>
								)}
								{!ready && !grant.error && (
									<>
										<ul className="flex flex-col gap-1 text-[13px]">
											{missing.map((m) => (
												<li
													key={m.permission}
													className="flex flex-wrap gap-x-1.5"
												>
													<span className="font-medium">
														{m.label} (read and write)
													</span>
													<span className="text-muted-foreground">{m.why}</span>
												</li>
											))}
											{grant.missing?.event && (
												<li className="flex flex-wrap gap-x-1.5">
													<span className="font-medium">
														Workflow job event
													</span>
													<span className="text-muted-foreground">
														Hear about queued jobs; tick it under Subscribe to
														events
													</span>
												</li>
											)}
										</ul>
										<ApprovalSteps grant={grant} />
									</>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</Tile>
	);
};

const JobRow = ({
	job,
	checked,
	onCheck,
}: {
	job: Job;
	checked: boolean;
	onCheck: (on: boolean) => void;
}) => {
	const id = `move-${job.path}-${job.jobId}`;
	const state = job.movable
		? "movable"
		: job.where === "dokploy"
			? "dokploy"
			: "stays";
	return (
		<li className="flex min-w-0 items-start gap-3 py-2 transition-colors duration-100 hover:bg-muted/30">
			<span className="flex h-5 w-4 shrink-0 items-center">
				{job.movable ? (
					<Checkbox
						id={id}
						checked={checked}
						onCheckedChange={(on) => onCheck(on === true)}
						aria-label={`Move ${job.jobId}`}
					/>
				) : (
					<span className={cn("size-2 rounded-full", DOT[state])} />
				)}
			</span>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<label
					htmlFor={job.movable ? id : undefined}
					className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm"
				>
					<span className="truncate font-medium">{job.name ?? job.jobId}</span>
					<span className="truncate font-mono text-[12px] text-muted-foreground">
						{job.path.replace(/^\.github\/workflows\//, "")}:{job.line}
					</span>
				</label>
				<span className="flex min-w-0 flex-wrap items-center gap-1.5 text-[13px]">
					<code className="truncate rounded bg-muted/60 px-1.5 font-mono text-[12px]">
						{job.runsOn}
					</code>
					{job.target && (
						<>
							<ArrowRight className="size-3 shrink-0 text-muted-foreground" />
							<code className="truncate rounded bg-blue-500/10 px-1.5 font-mono text-[12px] text-blue-700 dark:text-blue-300">
								[{job.target.join(", ")}]
							</code>
						</>
					)}
				</span>
				<span className="text-[13px] text-muted-foreground">{job.reason}</span>
			</span>
		</li>
	);
};

const RepoRow = ({
	repo,
	grant,
	defaultOpen,
}: {
	repo: RepoWorkflows;
	grant: Grant | undefined;
	defaultOpen: boolean;
}) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(defaultOpen);
	const movable = repo.jobs.filter((j) => j.movable);
	const [picked, setPicked] = useState<Set<string>>(
		() => new Set(movable.map(jobKey)),
	);
	const [opened, setOpened] = useState<{ url: string; number: number } | null>(
		null,
	);
	const move = api.ci.moveWorkflows.useMutation({
		onSuccess: (pr) => {
			setOpened(pr);
			toast.success(`Pull request #${pr.number} opened in ${repo.repo}`);
			void utils.ci.workflows.invalidate();
		},
		onError: (error) => {
			toast.error(error.message);
			void utils.ci.grants.invalidate();
		},
	});
	const chosen = movable.filter((j) => picked.has(jobKey(j)));
	const files = new Set(chosen.map((j) => j.path)).size;
	const blocked = (grant?.missingMove ?? []).length > 0;
	return (
		<li className="flex min-w-0 flex-col">
			<button
				type="button"
				onClick={() => setOpen(!open)}
				aria-expanded={open}
				className="group flex min-w-0 items-center gap-3 py-2.5 text-left transition-colors duration-100 hover:bg-muted/30"
			>
				<Workflow
					className={cn(
						"size-4 shrink-0",
						repo.summary.movable > 0
							? "text-blue-500"
							: "text-muted-foreground",
					)}
				/>
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="truncate text-sm font-medium">{repo.repo}</span>
					<span
						className={cn(
							"truncate text-[13px] text-muted-foreground",
							repo.error && "text-destructive",
						)}
					>
						{repoSummary(repo)}
					</span>
				</span>
				{repo.summary.movable > 0 && (
					<Badge variant="blue">{repo.summary.movable} can move</Badge>
				)}
				<ChevronDown
					className={cn(
						"size-4 shrink-0 text-muted-foreground transition-transform duration-160",
						open && "rotate-180",
					)}
				/>
			</button>
			{open && (
				<div className="t-tile-enter flex min-w-0 flex-col gap-3 pb-3 pl-7">
					{repo.error ? (
						<p className="text-[13px] text-muted-foreground">{repo.error}</p>
					) : (
						<ul className="flex flex-col divide-y divide-border/50">
							{repo.jobs.map((job) => (
								<JobRow
									key={jobKey(job)}
									job={job}
									checked={picked.has(jobKey(job))}
									onCheck={(on) => {
										const next = new Set(picked);
										if (on) next.add(jobKey(job));
										else next.delete(jobKey(job));
										setPicked(next);
									}}
								/>
							))}
						</ul>
					)}
					{movable.length > 0 && blocked && grant && (
						<AlertBlock type="warning">
							<div className="flex flex-col gap-2">
								<span>
									Moving jobs needs{" "}
									{(grant.missingMove ?? [])
										.map((p) => GRANT_INFO.get(p)?.label ?? p)
										.join(", ")}{" "}
									(read and write) on the GitHub App for {grant.name}.
								</span>
								<ApprovalSteps grant={grant} />
							</div>
						</AlertBlock>
					)}
					{opened && (
						<a
							href={opened.url}
							target="_blank"
							rel="noreferrer"
							className="inline-flex w-fit items-center gap-1.5 text-[13px] text-primary hover:underline"
						>
							<GitPullRequest className="size-3.5" />
							Pull request #{opened.number} is open. Merge it and these jobs run
							on your servers.
						</a>
					)}
					{movable.length > 0 && (
						<div className="flex flex-wrap items-center gap-2">
							<AlertDialog>
								<AlertDialogTrigger asChild>
									<Button
										size="sm"
										disabled={chosen.length === 0 || blocked}
										isLoading={move.isPending}
									>
										<GitPullRequest className="size-4" />
										Move to Dokploy runners
									</Button>
								</AlertDialogTrigger>
								<AlertDialogContent>
									<AlertDialogHeader>
										<AlertDialogTitle>
											Open a pull request in {repo.repo}?
										</AlertDialogTitle>
										<AlertDialogDescription>
											It changes runs-on for {plural(chosen.length, "job")} in{" "}
											{plural(files, "file")} on {repo.defaultBranch}. Nothing
											else in the files changes, and nothing runs on your
											servers until you merge it.
										</AlertDialogDescription>
									</AlertDialogHeader>
									<AlertDialogFooter>
										<AlertDialogCancel>Cancel</AlertDialogCancel>
										<Button
											onClick={() =>
												move.mutate({
													githubId: repo.githubId,
													repo: repo.repo,
													jobs: chosen.map((j) => ({
														path: j.path,
														jobId: j.jobId,
													})),
												})
											}
										>
											Open pull request
										</Button>
									</AlertDialogFooter>
								</AlertDialogContent>
							</AlertDialog>
							<span className="text-[13px] text-muted-foreground">
								{chosen.length} of {movable.length} picked
							</span>
						</div>
					)}
				</div>
			)}
		</li>
	);
};

const Stat = ({ label, value }: { label: string; value: number }) => (
	<div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border/60 bg-card/40 px-3 py-2">
		<span className="truncate text-[12px] text-muted-foreground">{label}</span>
		<span className="text-xl leading-7 font-semibold tracking-tight tabular-nums">
			{value}
		</span>
	</div>
);

/**
 * Every workflow job of the repositories the GitHub Apps can see, where it
 * runs now, and a pull request that moves the ones that fit to Dokploy.
 * With a project, only that project's repositories, and hidden when none
 * have workflows.
 */
export const WorkflowFinder = ({ projectId }: { projectId?: string }) => {
	const utils = api.useUtils();
	const input = projectId ? { projectId } : undefined;
	const { data, isPending, error } = api.ci.workflows.useQuery(input, {
		staleTime: 60_000,
		retry: false,
	});
	const { data: grants } = api.ci.grants.useQuery(undefined, {
		staleTime: 30_000,
		retry: false,
		enabled: !!data?.some((r) => r.summary.movable > 0),
	});
	const [rescanning, setRescanning] = useState(false);
	const withJobs = useMemo(
		() => (data ?? []).filter((r) => r.summary.jobs > 0 || r.error),
		[data],
	);
	if (isPending) return <TileSkeleton span={12} lines={5} />;
	if (projectId && (error || withJobs.length === 0)) return null;
	const totals = withJobs.reduce(
		(sum, r) => ({
			onGithub: sum.onGithub + r.summary.onGithub,
			movable: sum.movable + r.summary.movable,
			onDokploy: sum.onDokploy + r.summary.onDokploy,
		}),
		{ onGithub: 0, movable: 0, onDokploy: 0 },
	);
	const without = (data?.length ?? 0) - withJobs.length;
	return (
		<Tile
			span={12}
			title="Workflows"
			description="Every job in your repositories' workflows and where it runs. Jobs that fit move to your servers with one pull request."
			actions={
				<Button
					variant="outline"
					size="sm"
					isLoading={rescanning}
					onClick={async () => {
						setRescanning(true);
						try {
							const fresh = await utils.ci.workflows.fetch({
								...input,
								fresh: true,
							});
							utils.ci.workflows.setData(input, fresh);
						} catch (e) {
							toast.error(e instanceof Error ? e.message : "Scan failed");
						} finally {
							setRescanning(false);
						}
					}}
				>
					<RefreshCw className="size-4" />
					Scan again
				</Button>
			}
		>
			{error ? (
				<EmptyState
					icon={Workflow}
					title="Couldn't read the workflows"
					description={error.message}
					className="border-0 p-0"
				/>
			) : withJobs.length === 0 ? (
				<EmptyState
					icon={Workflow}
					title={
						data && data.length > 0
							? "None of your repositories has a workflow yet"
							: "No repositories to read"
					}
					description="Dokploy reads .github/workflows in every repository a connected GitHub App can see, and lists each job with where it runs."
					hints={[
						"Connect a GitHub App under Git providers, or add permissions above.",
						"Add a workflow to a repository, or scan again after a push.",
						"Pick the jobs that can move and open one pull request.",
					]}
					className="border-0 p-0"
				/>
			) : (
				<>
					<div className="grid grid-cols-3 gap-2">
						<Stat label="Jobs on GitHub" value={totals.onGithub} />
						<Stat label="Can move" value={totals.movable} />
						<Stat label="On Dokploy" value={totals.onDokploy} />
					</div>
					<ul className="flex flex-col divide-y divide-border/60">
						{withJobs.map((repo) => (
							<RepoRow
								key={`${repo.githubId}|${repo.repo}`}
								repo={repo}
								grant={grants?.find((g) => g.githubId === repo.githubId)}
								defaultOpen={withJobs.length <= 2 && repo.summary.movable > 0}
							/>
						))}
					</ul>
					{without > 0 && (
						<p className="text-[13px] text-muted-foreground">
							{without} more{" "}
							{without === 1 ? "repository has" : "repositories have"} no
							workflows.
						</p>
					)}
				</>
			)}
		</Tile>
	);
};

/** The project's workflows, for owners and admins, who can open the pull request. */
export const ProjectWorkflowFinder = ({ projectId }: { projectId: string }) => {
	const { data: member } = api.user.get.useQuery();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	if (
		isCloud !== false ||
		!(member?.role === "owner" || member?.role === "admin")
	)
		return null;
	return <WorkflowFinder projectId={projectId} />;
};
