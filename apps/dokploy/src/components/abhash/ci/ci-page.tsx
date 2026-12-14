import { useNavigate } from "@tanstack/react-router";
import { BookOpen, Search, SearchX, Workflow } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CiInsights } from "~/components/abhash/ci/ci-insights";
import { CiRunnersContent } from "~/components/abhash/ci/ci-runners";
import {
	CiRunRow,
	formatSeconds,
	RUNS_ON_DOKPLOY,
} from "~/components/abhash/ci/ci-ui";
import { DocsLinks } from "~/components/abhash/docs-links";
import {
	Stat,
	StatStrip,
	StatStripSkeleton,
} from "~/components/dashboard/analytics/observe-ui";
import {
	Bento,
	EmptyState,
	SettingRow,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { useRefreshInterval } from "~/utils/hooks/use-platform-defaults";

export const CI_TABS = ["runs", "insights", "runners"] as const;
export type CiTab = (typeof CI_TABS)[number];

const DOCS =
	"https://github.com/Abhash-Chakraborty/dokploy/blob/main/docs/ci-cd.md";
const ALL = "all";

type Status = "passed" | "failed" | "running" | "queued" | "cancelled";
type Kind = "dokploy" | "github" | "self-hosted";

const useDebounced = (value: string, ms = 250) => {
	const [debounced, setDebounced] = useState(value);
	useEffect(() => {
		const timer = window.setTimeout(() => setDebounced(value), ms);
		return () => window.clearTimeout(timer);
	}, [value, ms]);
	return debounced;
};

const FilterSelect = ({
	label,
	value,
	onChange,
	options,
	className,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	options: { value: string; label: string }[];
	className?: string;
}) => (
	<Select value={value} onValueChange={onChange}>
		<SelectTrigger
			className={cn("w-auto min-w-36", className)}
			aria-label={label}
		>
			<SelectValue />
		</SelectTrigger>
		<SelectContent>
			<SelectItem value={ALL}>{label}</SelectItem>
			{options.map((o) => (
				<SelectItem key={o.value} value={o.value}>
					{o.label}
				</SelectItem>
			))}
		</SelectContent>
	</Select>
);

const NoRunsYet = () => (
	<EmptyState
		icon={Workflow}
		title="No CI jobs yet"
		description="Dokploy records every GitHub Actions job of the repositories your GitHub App can see, on Dokploy runners and GitHub-hosted ones alike. The first job shows up here when GitHub reports it."
		hints={[
			"Install the Dokploy GitHub App on the repository under Git providers, with the Workflow job event.",
			<>
				To run a job on your own servers, set{" "}
				<code className="rounded bg-muted px-1 font-mono text-xs">
					{RUNS_ON_DOKPLOY}
				</code>{" "}
				in the workflow and turn on runners in the Runners tab.
			</>,
			"Push a commit. Steps, the full log and, for failures, the likely cause appear when the job ends.",
		]}
		action={
			<Button variant="outline" size="sm" asChild>
				<a href={DOCS} target="_blank" rel="noreferrer">
					<BookOpen className="size-4" />
					Read the CI guide
				</a>
			</Button>
		}
	/>
);

const RunsTab = () => {
	const refreshMs = useRefreshInterval("listsSeconds");
	const liveMs = useRefreshInterval("liveStatusSeconds");
	const [search, setSearch] = useState("");
	const q = useDebounced(search);
	const [repo, setRepo] = useState(ALL);
	const [branch, setBranch] = useState(ALL);
	const [workflow, setWorkflow] = useState(ALL);
	const [status, setStatus] = useState(ALL);
	const [kind, setKind] = useState(ALL);
	const [limit, setLimit] = useState(50);
	const filters = {
		repo: repo === ALL ? undefined : repo,
		branch: branch === ALL ? undefined : branch,
		workflow: workflow === ALL ? undefined : workflow,
		status: status === ALL ? undefined : (status as Status),
		runnerKind: kind === ALL ? undefined : (kind as Kind),
		q: q.trim() || undefined,
	};
	const filtered = Object.values(filters).some(Boolean);
	const { data: facets } = api.ciRuns.facets.useQuery();
	const { data: stats } = api.ciRuns.stats.useQuery(filters, {
		refetchInterval: refreshMs,
	});
	const { data, isPending } = api.ciRuns.list.useQuery(
		{ ...filters, limit },
		{
			// Poll faster while something runs, so steps and status keep up.
			refetchInterval: (query) =>
				query.state.data?.runs.some((r) => r.status !== "completed")
					? Math.min(liveMs || 5000, 5000)
					: refreshMs,
			placeholderData: (prev) => prev,
		},
	);
	const clear = () => {
		setSearch("");
		setRepo(ALL);
		setBranch(ALL);
		setWorkflow(ALL);
		setStatus(ALL);
		setKind(ALL);
	};
	const list = (values: string[] | undefined) =>
		(values ?? []).map((v) => ({ value: v, label: v }));
	const nothingEver = !filtered && !isPending && (data?.runs.length ?? 0) === 0;

	return (
		<div className="flex flex-col gap-4">
			{stats ? (
				<StatStrip>
					<Stat
						label="Runs today"
						value={stats.today}
						caption={
							stats.failedToday > 0
								? `${stats.failedToday} failed`
								: stats.running > 0
									? `${stats.running} running now`
									: "None failed"
						}
						badge={
							stats.failedToday > 0 ? (
								<span className="size-1.5 rounded-full bg-status-failed" />
							) : undefined
						}
					/>
					<Stat
						label="Pass rate, 7 days"
						value={stats.passRate7d === null ? "—" : `${stats.passRate7d}%`}
						caption={`${stats.finished7d} finished ${stats.finished7d === 1 ? "job" : "jobs"}`}
					/>
					<Stat
						label="Median duration"
						value={formatSeconds(stats.medianDuration)}
						caption="Finished jobs, last 7 days"
					/>
					<Stat
						label="Median queue time"
						value={formatSeconds(stats.medianQueue)}
						caption="From queued to a runner picking it up"
					/>
				</StatStrip>
			) : (
				<StatStripSkeleton />
			)}
			<div className="flex flex-wrap items-center gap-2">
				<div className="relative w-full sm:w-64">
					<Input
						placeholder="Search repo, job, branch, commit"
						value={search}
						onChange={(e) => setSearch(e.target.value)}
						className="pl-8"
						aria-label="Search jobs"
					/>
					<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
				</div>
				<FilterSelect
					label="All repositories"
					value={repo}
					onChange={setRepo}
					options={list(facets?.repos)}
				/>
				<FilterSelect
					label="All branches"
					value={branch}
					onChange={setBranch}
					options={list(facets?.branches)}
				/>
				<FilterSelect
					label="All workflows"
					value={workflow}
					onChange={setWorkflow}
					options={list(facets?.workflows)}
				/>
				<FilterSelect
					label="Any status"
					value={status}
					onChange={setStatus}
					options={[
						{ value: "failed", label: "Failed" },
						{ value: "passed", label: "Passed" },
						{ value: "running", label: "Running" },
						{ value: "queued", label: "Queued" },
						{ value: "cancelled", label: "Cancelled" },
					]}
				/>
				<FilterSelect
					label="Any runner"
					value={kind}
					onChange={setKind}
					options={[
						{ value: "dokploy", label: "Dokploy" },
						{ value: "github", label: "GitHub-hosted" },
						{ value: "self-hosted", label: "Other self-hosted" },
					]}
				/>
				{filtered && (
					<Button variant="ghost" size="sm" onClick={clear}>
						Clear
					</Button>
				)}
			</div>
			{isPending ? (
				<ListSkeleton rowHeight={58} columns={3} />
			) : nothingEver ? (
				<NoRunsYet />
			) : (data?.runs.length ?? 0) === 0 ? (
				<EmptyState
					icon={SearchX}
					title="No jobs match these filters"
					description="Try another branch or status, or clear the filters."
					action={
						<Button variant="outline" size="sm" onClick={clear}>
							Clear filters
						</Button>
					}
				/>
			) : (
				<Tile span={12} bodyClassName="pt-1">
					<ul className="flex flex-col divide-y divide-border/60">
						{data?.runs.map((run) => (
							<CiRunRow key={run.id} run={run} />
						))}
					</ul>
					{data?.nextBefore &&
						(limit < 200 ? (
							<Button
								variant="outline"
								size="sm"
								className="self-center"
								onClick={() => setLimit((l) => Math.min(200, l + 50))}
							>
								Show more
							</Button>
						) : (
							<p className="text-center text-[13px] text-muted-foreground">
								Showing the newest 200. Filter to find older jobs.
							</p>
						))}
				</Tile>
			)}
		</div>
	);
};

const HistorySettings = () => {
	const utils = api.useUtils();
	const { data } = api.ciRuns.settings.useQuery();
	const save = api.ciRuns.saveSettings.useMutation({
		onSuccess: () => {
			utils.ciRuns.settings.invalidate();
			toast.success("Saved");
		},
		onError: (error) => toast.error(error.message),
	});
	const [days, setDays] = useState<number | null>(null);
	if (!data) return null;
	const logDays = days ?? data.logDays;
	return (
		<Bento>
			<Tile
				span={12}
				title="History and AI"
				description="How long job logs stay on this server, and whether failures get an AI explanation on their own."
			>
				<SettingRow
					htmlFor="ci-log-days"
					label="Keep job logs"
					description="Older logs are deleted within the hour. Job details, steps and failure cards stay."
					control={
						<div className="flex items-center gap-2">
							<Input
								id="ci-log-days"
								type="number"
								min={1}
								max={365}
								className="w-20 tabular-nums"
								value={logDays}
								onChange={(e) => setDays(Number(e.target.value) || 1)}
								onBlur={() =>
									logDays !== data.logDays && save.mutate({ ...data, logDays })
								}
							/>
							<span className="text-[13px] text-muted-foreground">days</span>
						</div>
					}
				/>
				<SettingRow
					htmlFor="ci-auto-explain"
					label="Explain failures automatically"
					description="Sends each failure card, with secrets masked, to the AI provider set under Settings, AI."
					control={
						<Switch
							id="ci-auto-explain"
							checked={data.explainAutomatically}
							onCheckedChange={(on) =>
								save.mutate({ ...data, explainAutomatically: on })
							}
						/>
					}
				/>
			</Tile>
		</Bento>
	);
};

export const CiPage = ({ tab }: { tab: CiTab }) => {
	const navigate = useNavigate();
	const { data: member } = api.user.get.useQuery();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const canManage =
		!isCloud && (member?.role === "owner" || member?.role === "admin");
	const current = tab === "runners" && !canManage && member ? "runs" : tab;
	const setTab = (value: string) => {
		if (!CI_TABS.includes(value as CiTab)) return;
		navigate({
			to: "/dashboard/ci",
			search: { tab: value === "runs" ? undefined : value },
			replace: true,
		});
	};
	return (
		<PageContainer>
			<PageHeader
				title="CI"
				description="Every GitHub Actions job of your connected repositories, with its log, the likely cause when it fails, and where it ran."
				actions={<DocsLinks guide="ci-cd" />}
			/>
			<Tabs value={current} onValueChange={setTab} className="w-full">
				<TabsList>
					<TabsTrigger value="runs">Runs</TabsTrigger>
					<TabsTrigger value="insights">Insights</TabsTrigger>
					{canManage && <TabsTrigger value="runners">Runners</TabsTrigger>}
				</TabsList>
				<TabsContent value="runs" className="mt-0 pt-4">
					<RunsTab />
				</TabsContent>
				<TabsContent value="insights" className="mt-0 pt-4">
					<CiInsights />
				</TabsContent>
				{canManage && (
					<TabsContent
						value="runners"
						className="mt-0 flex flex-col gap-4 pt-4"
					>
						<HistorySettings />
						<CiRunnersContent />
					</TabsContent>
				)}
			</Tabs>
		</PageContainer>
	);
};
