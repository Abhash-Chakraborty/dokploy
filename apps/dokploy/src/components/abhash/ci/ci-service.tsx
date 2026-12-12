import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import { Workflow } from "lucide-react";
import {
	CiRunRow,
	CiStatusIcon,
	outcomeOf,
	RUNS_ON_DOKPLOY,
} from "~/components/abhash/ci/ci-ui";
import { EmptyState, Tile } from "~/components/shared/layout";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

const PassRate = ({ value }: { value: number | null }) =>
	value === null ? null : (
		<span
			className={cn(
				"text-xl leading-7 font-semibold tracking-tight tabular-nums",
				value < 80 && "text-status-failed",
			)}
		>
			{value}
			<span className="ml-1 text-[13px] font-normal text-muted-foreground">
				% pass
			</span>
		</span>
	);

/** The repository's latest CI jobs on a service built from GitHub. */
export const ServiceCiCard = ({
	type,
	id,
}: {
	type: "application" | "compose";
	id: string;
}) => {
	const { data, isPending } = api.ciRuns.forService.useQuery(
		{ type, id },
		{ refetchInterval: 30_000 },
	);
	if (isPending) return <TileSkeleton span={12} lines={4} />;
	if (!data) return null;
	return (
		<Tile
			span={12}
			title="CI"
			description={`GitHub Actions jobs of ${data.repo}${data.branch ? ` on ${data.branch}` : ""}.`}
			actions={
				<>
					<PassRate value={data.passRate} />
					<Button variant="outline" size="sm" asChild>
						<Link to="/dashboard/ci">All runs</Link>
					</Button>
				</>
			}
		>
			{data.runs.length === 0 ? (
				<EmptyState
					icon={Workflow}
					title="No CI jobs recorded for this repository yet"
					description={`Jobs show up here when GitHub reports them through the Dokploy GitHub App. Use ${RUNS_ON_DOKPLOY} to run them on your servers.`}
					className="border-0 p-0"
				/>
			) : (
				<ul className="flex flex-col divide-y divide-border/60">
					{data.runs.slice(0, 6).map((run) => (
						<CiRunRow key={run.id} run={run} compact />
					))}
				</ul>
			)}
		</Tile>
	);
};

/** Workflows of the project's repositories, failing ones first. Hidden when there are none. */
export const ProjectCiSummary = ({ projectId }: { projectId: string }) => {
	const { data } = api.ciRuns.forProject.useQuery(
		{ projectId },
		{ refetchInterval: 60_000 },
	);
	if (!data || data.workflows.length === 0) return null;
	return (
		<Tile
			span={12}
			title="CI"
			description={
				data.failing > 0
					? `${data.failing} of ${data.workflows.length} jobs failing on their latest run`
					: `All ${data.workflows.length} jobs passing on their latest run`
			}
			actions={
				<>
					<PassRate value={data.passRate} />
					<Button variant="outline" size="sm" asChild>
						<Link to="/dashboard/ci">All runs</Link>
					</Button>
				</>
			}
		>
			<ul className="grid gap-x-6 sm:grid-cols-2 xl:grid-cols-3">
				{data.workflows.map((w) => (
					<li
						key={`${w.repo}|${w.workflowName}|${w.jobName}`}
						className="relative flex min-w-0 items-center gap-3 border-b border-border/50 py-2 transition-colors duration-100 hover:bg-muted/30"
					>
						<CiStatusIcon outcome={outcomeOf(w.latest)} />
						<span className="flex min-w-0 flex-1 flex-col">
							<Link
								to="/dashboard/ci/jobs/$jobId"
								params={{ jobId: w.latest.id }}
								className="truncate text-sm after:absolute after:inset-0"
							>
								{[w.workflowName, w.jobName].filter(Boolean).join(" / ")}
							</Link>
							<span className="truncate text-[13px] text-muted-foreground">
								{w.repo} · {w.latest.branch} ·{" "}
								{formatDistanceToNow(new Date(w.latest.createdAt), {
									addSuffix: true,
								})}
							</span>
						</span>
						{w.passRate !== null && (
							<span
								className={cn(
									"shrink-0 text-[13px] tabular-nums text-muted-foreground",
									w.passRate < 80 && "text-status-failed",
								)}
							>
								{w.passRate}%
							</span>
						)}
					</li>
				))}
			</ul>
		</Tile>
	);
};
