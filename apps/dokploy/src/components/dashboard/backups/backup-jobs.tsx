import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import { ArrowUpRight, DatabaseBackup, Play } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	describeTiers,
	RetentionDialog,
} from "~/components/abhash/backups/retention-dialog";
import { EmptyState } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { describeCron } from "~/lib/cron-text";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { useRefreshInterval } from "~/utils/hooks/use-platform-defaults";

type Job = RouterOutputs["abhashBackups"]["jobs"][number];

// The catalog returns hrefs like "/path?tab=backups"; the router takes the
// path and search params separately.
const splitHref = (href: string) => {
	const url = new URL(href, "http://local");
	return {
		to: url.pathname,
		search: Object.fromEntries(url.searchParams),
	};
};

const KIND_LABEL: Record<Job["kind"], string> = {
	dump: "database dump",
	volume: "volume",
	dokploy: "panel",
	restic: "restic",
};

const RunStatus = ({ job }: { job: Job }) => {
	if (!job.lastRun) {
		return <span className="text-muted-foreground">Never ran</span>;
	}
	const { status, at, error } = job.lastRun;
	const when = formatDistanceToNow(new Date(at), { addSuffix: true });
	const tone =
		status === "error"
			? "bg-status-failed"
			: status === "running"
				? "bg-status-deploying animate-pulse"
				: "bg-status-running";
	const label = (
		<span
			className={cn(
				"inline-flex items-center gap-2",
				status === "error" && "text-status-failed",
			)}
		>
			<span className={cn("size-1.5 shrink-0 rounded-full", tone)} />
			{status === "error"
				? `Failed ${when}`
				: status === "running"
					? "Running now"
					: when}
		</span>
	);
	if (!error) return label;
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span className="cursor-help">{label}</span>
			</TooltipTrigger>
			<TooltipContent className="max-w-sm font-mono">{error}</TooltipContent>
		</Tooltip>
	);
};

export const BackupJobs = () => {
	const utils = api.useUtils();
	const refreshMs = useRefreshInterval("listsSeconds");
	const { data: jobs, isPending } = api.abhashBackups.jobs.useQuery(undefined, {
		refetchInterval: refreshMs,
	});
	const postgres = api.backup.manualBackupPostgres.useMutation();
	const mysql = api.backup.manualBackupMySql.useMutation();
	const mariadb = api.backup.manualBackupMariadb.useMutation();
	const mongo = api.backup.manualBackupMongo.useMutation();
	const libsql = api.backup.manualBackupLibsql.useMutation();
	const compose = api.backup.manualBackupCompose.useMutation();
	const webServer = api.backup.manualBackupWebServer.useMutation();
	const volume = api.volumeBackups.runManually.useMutation();
	const restic = api.abhashBackups.runNow.useMutation();
	const { data: retention } = api.abhashBackups.retention.useQuery();
	const [running, setRunning] = useState<string | null>(null);

	const runJob = async (job: Job) => {
		const { run } = job;
		setRunning(job.id);
		try {
			if (run.engine === "volume") {
				await volume.mutateAsync({ volumeBackupId: run.volumeBackupId });
			} else if (run.engine === "restic") {
				await restic.mutateAsync({ policyId: run.policyId });
			} else {
				const input = { backupId: run.backupId };
				if (run.databaseType === "web-server")
					await webServer.mutateAsync(input);
				else if (run.backupType === "compose") await compose.mutateAsync(input);
				else if (run.databaseType === "postgres")
					await postgres.mutateAsync(input);
				else if (run.databaseType === "mysql") await mysql.mutateAsync(input);
				else if (run.databaseType === "mariadb")
					await mariadb.mutateAsync(input);
				else if (run.databaseType === "mongo") await mongo.mutateAsync(input);
				else if (run.databaseType === "libsql") await libsql.mutateAsync(input);
			}
			toast.success(`${job.name}: backup started`);
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "The backup did not start",
			);
		} finally {
			setRunning(null);
			await utils.abhashBackups.jobs.invalidate();
		}
	};

	if (isPending) {
		return <ListSkeleton rowHeight={53} columns={4} />;
	}
	if (!jobs?.length) {
		return (
			<EmptyState
				icon={DatabaseBackup}
				title="No backups yet"
				description="A backup copies a database, a volume or Dokploy itself to your storage on a schedule."
				hints={[
					"Add an S3 destination under Storage.",
					"Choose New backup and pick a database, a volume or Dokploy itself.",
					"Test a restore once from the database's Backups tab to prove it works.",
				]}
			/>
		);
	}

	const groups = new Map<string, Job[]>();
	for (const job of jobs) {
		const key = job.project ?? "Other";
		groups.set(key, [...(groups.get(key) ?? []), job]);
	}

	return (
		<div className="overflow-x-auto">
			<table className="w-full text-[13px]">
				<thead>
					<tr className="border-b border-border/60 text-left text-xs text-muted-foreground">
						<th className="h-9 pr-4 font-medium">What</th>
						<th className="hidden h-9 pr-4 font-medium sm:table-cell">When</th>
						<th className="hidden h-9 pr-4 font-medium md:table-cell">Where</th>
						<th className="h-9 pr-4 font-medium">Last run</th>
						<th className="h-9 w-px">
							<span className="sr-only">Actions</span>
						</th>
					</tr>
				</thead>
				{[...groups.entries()].map(([project, rows]) => (
					<tbody key={project}>
						<tr>
							<th
								colSpan={5}
								className="pt-4 pb-1.5 text-left text-xs font-medium text-muted-foreground"
							>
								{project}
							</th>
						</tr>
						{rows.map((job) => (
							<tr
								key={job.id}
								className={cn(
									"border-b border-border/60",
									!job.enabled && "text-muted-foreground",
								)}
							>
								<td className="py-2 pr-4">
									<span className="block font-medium">{job.name}</span>
									<span className="block text-xs text-muted-foreground">
										{[
											KIND_LABEL[job.kind],
											job.service,
											retention?.[job.id] &&
												`keeps ${describeTiers(retention[job.id])}`,
											!job.enabled && "paused",
										]
											.filter(Boolean)
											.join(" · ")}
									</span>
								</td>
								<td className="hidden py-2 pr-4 sm:table-cell">
									{describeCron(job.schedule) ?? (
										<span className="font-mono text-xs">{job.schedule}</span>
									)}
								</td>
								<td className="hidden py-2 pr-4 md:table-cell">
									{job.storage}
								</td>
								<td className="py-2 pr-4">
									<RunStatus job={job} />
								</td>
								<td className="py-2 text-right whitespace-nowrap">
									<Button
										variant="ghost"
										size="sm"
										isLoading={running === job.id}
										onClick={() => runJob(job)}
									>
										{running !== job.id && <Play className="size-3.5" />}
										<span className="hidden sm:inline">Run now</span>
										<span className="sr-only sm:hidden">
											Run {job.name} now
										</span>
									</Button>
									{job.run.engine !== "restic" && (
										<RetentionDialog
											jobId={job.id}
											jobName={job.name}
											current={retention?.[job.id]}
										/>
									)}
									{job.href && (
										<Button variant="ghost" size="icon-sm" asChild>
											<Link
												{...splitHref(job.href)}
												aria-label={`Open ${job.name}`}
											>
												<ArrowUpRight className="size-4" />
											</Link>
										</Button>
									)}
								</td>
							</tr>
						))}
					</tbody>
				))}
			</table>
		</div>
	);
};
