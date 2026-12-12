import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import {
	CheckCircle2,
	Database,
	DatabaseBackup,
	FlaskConical,
	HardDrive,
	KeyRound,
	LifeBuoy,
	Server,
	XCircle,
} from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState, StatTile, Tile } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";

type Recovery = RouterOutputs["upkeep"]["recovery"];
type Job = Recovery["jobs"][number];

const ago = (value: string | Date) =>
	formatDistanceToNow(new Date(value), { addSuffix: true });

const KIND: Record<Job["kind"], { label: string; icon: typeof Database }> = {
	dokploy: { label: "Dokploy", icon: Server },
	dump: { label: "Database dump", icon: Database },
	volume: { label: "Volume", icon: HardDrive },
	restic: { label: "Restic", icon: DatabaseBackup },
};

const STEPS: { title: string; body: ReactNode }[] = [
	{
		title: "Install Dokploy on the new server",
		body: "Use the same version the old server ran, so the database schema matches.",
	},
	{
		title: "Restore Dokploy's own backup",
		body: "Settings → Web server → Restore, pick the latest backup. It brings back the database, Traefik config and every app's files under /etc/dokploy.",
	},
	{
		title: "Bring back the secrets",
		body: (
			<>
				If the backup did not include the encryption key, import the{" "}
				<Link to="/dashboard/vault" className="underline underline-offset-2">
					Vault recovery kit
				</Link>{" "}
				you downloaded. Without it, stored secrets can't be read.
			</>
		),
	},
	{
		title: "Reconnect the servers",
		body: "Point DNS at the new address, then re-run setup on each remote server from the Servers page so they trust the new host.",
	},
	{
		title: "Restore each database",
		body: "Open each database's Backups tab and restore its latest dump, or restore a restic snapshot from Backups.",
	},
	{
		title: "Redeploy and check",
		body: "Deploy every project, then run the drills here and on the Backups page to confirm the copies are good.",
	},
];

const JobRow = ({ job }: { job: Job }) => {
	const { label, icon: Icon } = KIND[job.kind];
	const ok = job.lastRun?.status === "done";
	return (
		<li className="t-route flex items-center gap-3 border-b border-border/50 py-2.5 last:border-b-0">
			<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
				<Icon className="size-4" aria-hidden />
			</span>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="flex items-center gap-2 text-sm font-medium">
					<span className="truncate">{job.name}</span>
					<Badge variant="outline" className="text-[10px]">
						{label}
					</Badge>
					{!job.enabled && (
						<Badge variant="secondary" className="text-[10px]">
							paused
						</Badge>
					)}
				</span>
				<span className="truncate text-xs text-muted-foreground">
					{job.project ? `${job.project} · ` : ""}to {job.storage}
				</span>
			</span>
			<span
				className={cn(
					"text-xs tabular-nums",
					!job.lastRun
						? "text-muted-foreground"
						: ok
							? "text-muted-foreground"
							: "text-red-600 dark:text-red-400",
				)}
			>
				{!job.lastRun
					? "Never ran"
					: ok
						? `Worked ${ago(job.lastRun.at)}`
						: `Failed ${ago(job.lastRun.at)}`}
			</span>
		</li>
	);
};

export const RecoveryPage = () => {
	const utils = api.useUtils();
	const { data, isPending, error } = api.upkeep.recovery.useQuery(undefined, {
		refetchInterval: (query) => (query.state.data?.running ? 3_000 : false),
	});
	const run = api.upkeep.runRecoveryDrill.useMutation({
		onSuccess: async () => {
			toast.success("Drill started. It takes a minute or two.");
			await utils.upkeep.recovery.invalidate();
		},
		onError: (err) => toast.error(err.message),
	});
	const jobs = data?.jobs ?? [];
	const dokployJobs = jobs.filter((job) => job.kind === "dokploy");
	const lastDrill = data?.lastDrill;
	const uncovered = (data?.databases ?? []).filter((row) => !row.covered);
	const value = (node: ReactNode) =>
		isPending ? <Skeleton className="my-1.5 h-5 w-16" /> : node;

	return (
		<PageContainer>
			<PageHeader
				title="Recovery"
				description="If this server is lost: what is backed up, where it goes, when it last worked, and how to bring everything back on a new server."
				actions={
					<DialogAction
						type="default"
						title="Run a recovery drill?"
						description="Downloads the latest Dokploy backup, restores it into a throwaway Postgres container on this server, checks the tables and rows, then removes the container. The live database is not touched."
						onClick={() => run.mutate()}
					>
						<Button
							size="sm"
							isLoading={run.isPending || data?.running}
							disabled={!data?.dokployBackup || data?.cloud}
						>
							<FlaskConical className="size-4" />
							Run drill
						</Button>
					</DialogAction>
				}
			/>
			<Bento>
				<StatTile
					label="Dokploy backup"
					value={value(
						dokployJobs[0]?.lastRun ? (
							ago(dokployJobs[0].lastRun.at)
						) : data?.dokployBackup ? (
							"Never ran"
						) : (
							<span className="text-red-600 dark:text-red-400">Not set up</span>
						),
					)}
					hint={
						dokployJobs[0]
							? `To ${dokployJobs[0].storage}`
							: "Settings → Web server"
					}
				/>
				<StatTile
					label="Last drill"
					value={value(
						lastDrill ? (
							<span
								className={cn(
									lastDrill.status === "failed" &&
										"text-red-600 dark:text-red-400",
								)}
							>
								{lastDrill.status === "passed" ? "Passed" : "Failed"}
							</span>
						) : (
							"Never"
						),
					)}
					hint={lastDrill ? ago(lastDrill.startedAt) : "Runs every Sunday"}
				/>
				<StatTile
					label="Backup jobs"
					value={value(jobs.length)}
					hint={`${jobs.filter((job) => job.lastRun && job.lastRun.status !== "done").length} failed last time`}
				/>
				<StatTile
					label="Databases without backup"
					value={value(
						<span
							className={cn(
								uncovered.length > 0 && "text-red-600 dark:text-red-400",
							)}
						>
							{uncovered.length}
						</span>,
					)}
					hint={`of ${data?.databases.length ?? 0} databases`}
				/>

				{error && (
					<Tile span={12}>
						<AlertBlock type="error">{error.message}</AlertBlock>
					</Tile>
				)}

				{isPending ? (
					<TileSkeleton span={7} lines={6} />
				) : (
					<Tile
						span={7}
						title="What is backed up"
						description="Dokploy itself, database dumps, volumes and restic policies, with where each goes and its last run."
					>
						{jobs.length === 0 ? (
							<EmptyState
								icon={DatabaseBackup}
								title="Nothing is backed up yet"
								description="Losing this server would lose every app's settings and data."
								hints={[
									"Set up Dokploy's own backup in Settings → Web server",
									"Add a backup to each database from its Backups tab",
								]}
							/>
						) : (
							<ul className="flex flex-col">
								{jobs.map((job) => (
									<JobRow key={`${job.kind}-${job.id}`} job={job} />
								))}
							</ul>
						)}
						{uncovered.length > 0 && (
							<AlertBlock type="warning">
								No backup for {uncovered.map((row) => row.name).join(", ")}.
							</AlertBlock>
						)}
					</Tile>
				)}

				{isPending ? (
					<TileSkeleton span={5} lines={6} />
				) : (
					<Tile
						span={5}
						title="Recovery drills"
						description="The latest Dokploy backup restored into a throwaway database and checked. Runs every Sunday; a failure is sent to channels with Dokploy backup alerts."
					>
						{data?.drills.length ? (
							<ul className="flex flex-col">
								{data.drills.map((drill) => (
									<li
										key={drill.id}
										className="t-route flex flex-col gap-1 border-b border-border/50 py-2.5 last:border-b-0"
									>
										<span className="flex items-center gap-2 text-sm">
											{drill.status === "passed" ? (
												<CheckCircle2 className="size-4 text-status-running" />
											) : drill.status === "failed" ? (
												<XCircle className="size-4 text-status-failed" />
											) : (
												<Skeleton className="size-4 rounded-full" />
											)}
											<span className="font-medium">
												{drill.status === "running"
													? "Running"
													: drill.status === "passed"
														? "Passed"
														: "Failed"}
											</span>
											<span className="text-xs text-muted-foreground">
												{drill.trigger === "schedule" ? "Weekly" : "By hand"}
												{drill.durationMs
													? ` · ${Math.round(drill.durationMs / 1000)} s`
													: ""}
											</span>
											<span className="ml-auto text-xs text-muted-foreground">
												{ago(drill.startedAt)}
											</span>
										</span>
										{drill.error && (
											<p className="line-clamp-2 font-mono text-xs text-muted-foreground">
												{drill.error}
											</p>
										)}
										{drill.checks.length > 0 && (
											<span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
												{drill.checks.map((check) => (
													<span
														key={check.name}
														className={cn(
															!check.ok && "text-red-600 dark:text-red-400",
														)}
													>
														{check.name}: {check.detail}
													</span>
												))}
											</span>
										)}
									</li>
								))}
							</ul>
						) : (
							<EmptyState
								icon={FlaskConical}
								title="No drill yet"
								description={
									data?.dokployBackup
										? "Run one to prove the latest backup restores."
										: "Set up Dokploy's own backup first, then run a drill."
								}
							/>
						)}
					</Tile>
				)}

				<Tile
					span={12}
					title="Bring everything back on a new server"
					description="The order matters: Dokploy first, then its secrets, then the servers and databases."
					actions={
						<Button variant="ghost" size="sm" asChild>
							<Link to="/dashboard/vault">
								<KeyRound className="size-4" />
								Vault recovery kit
							</Link>
						</Button>
					}
				>
					<ol className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
						{STEPS.map((step, index) => (
							<li
								key={step.title}
								className="flex gap-3 rounded-lg bg-muted/40 p-3"
							>
								<span className="grid size-7 shrink-0 place-items-center rounded-full bg-background text-xs font-semibold tabular-nums">
									{index + 1}
								</span>
								<span className="flex flex-col gap-0.5">
									<span className="text-sm font-medium">{step.title}</span>
									<span className="text-xs text-muted-foreground">
										{step.body}
									</span>
								</span>
							</li>
						))}
					</ol>
				</Tile>
			</Bento>
			{!isPending && !data?.dokployBackup && !data?.cloud && (
				<EmptyState
					icon={LifeBuoy}
					title="Dokploy's own backup is off"
					description="Without it, a lost server means setting up every project again by hand."
					action={
						<Button size="sm" asChild>
							<Link to="/dashboard/settings/server">Set it up</Link>
						</Button>
					}
				/>
			)}
		</PageContainer>
	);
};
