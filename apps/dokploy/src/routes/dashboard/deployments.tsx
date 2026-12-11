import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import {
	DeploymentFilters,
	ShowDeploymentsTable,
} from "~/components/dashboard/deployments/show-deployments-table";
import { ShowQueueTable } from "~/components/dashboard/deployments/show-queue-table";
import { Bento, SPAN } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TileSkeleton, useShowAfter } from "~/components/shared/skeletons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { pageTitle } from "~/lib/head";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { useRefreshInterval } from "~/utils/hooks/use-platform-defaults";

const TAB_VALUES = ["deployments", "queue"] as const;
type TabValue = (typeof TAB_VALUES)[number];

function isValidTab(t: string): t is TabValue {
	return TAB_VALUES.includes(t as TabValue);
}

export const Route = createFileRoute("/dashboard/deployments")({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.deployment.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Deployments"),
	component: DeploymentsPage,
});

const DAY_HOURS = 24;

function SummaryTile({
	label,
	dot,
	value,
	hint,
	active,
	onClick,
}: {
	label: string;
	dot: string;
	value: ReactNode;
	hint: string;
	active: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			aria-pressed={active}
			onClick={onClick}
			className={cn(
				"t-tile-enter flex min-w-0 flex-col gap-1 rounded-xl border border-border/70 bg-card/40 px-4 py-3.5 text-left transition-colors duration-100 hover:border-foreground/30 hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
				SPAN[4],
				active && "border-foreground/40 bg-muted/40",
			)}
		>
			<span className="flex items-center gap-2 text-[13px] text-muted-foreground">
				<span className={cn("size-1.5 rounded-full", dot)} aria-hidden />
				{label}
			</span>
			<span className="text-2xl leading-8 font-semibold tracking-tight tabular-nums">
				{value}
			</span>
			<span className="truncate text-xs text-muted-foreground">{hint}</span>
		</button>
	);
}

function SummarySkeleton() {
	const show = useShowAfter();
	if (!show) return null;
	return (
		<Bento>
			<TileSkeleton span={4} lines={1} />
			<TileSkeleton span={4} lines={1} />
			<TileSkeleton span={4} lines={1} />
		</Bento>
	);
}

function DeploymentsPage() {
	const { tab: requested } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const tab: TabValue =
		requested && isValidTab(requested) ? requested : "deployments";

	// Lifted here so the filter toolbar can sit inline with the tabs row
	// instead of stacking onto its own line below them.
	const [globalFilter, setGlobalFilter] = useState("");
	const [statusFilter, setStatusFilter] = useState("all");
	const [typeFilter, setTypeFilter] = useState("all");
	const [windowHours, setWindowHours] = useState<number | null>(null);
	const filters = {
		globalFilter,
		setGlobalFilter,
		statusFilter,
		setStatusFilter,
		typeFilter,
		setTypeFilter,
		windowHours,
		setWindowHours,
	};

	const refreshMs = useRefreshInterval("listsSeconds");
	const { data: deployments, isPending } =
		api.deployment.allCentralized.useQuery(undefined, {
			refetchInterval: refreshMs,
		});
	const summary = useMemo(() => {
		if (!deployments) return null;
		const since = Date.now() - DAY_HOURS * 3_600_000;
		let running = 0;
		let succeeded = 0;
		let failed = 0;
		for (const d of deployments) {
			if (d.status === "running") running += 1;
			if (new Date(d.createdAt).getTime() < since) continue;
			if (d.status === "done") succeeded += 1;
			if (d.status === "error") failed += 1;
		}
		return { running, succeeded, failed };
	}, [deployments]);

	const setTab = (value: string) => {
		if (!isValidTab(value)) return;
		navigate({ search: { tab: value }, replace: true });
	};

	const isActive = (status: string, hours: number | null) =>
		tab === "deployments" && statusFilter === status && windowHours === hours;
	// A summary tile is a shortcut for the matching filters; pressing it again
	// puts the table back to everything.
	const applySummary = (status: string, hours: number | null) => {
		const active = isActive(status, hours);
		setStatusFilter(active ? "all" : status);
		setWindowHours(active ? null : hours);
		setTab("deployments");
	};

	return (
		<PageContainer>
			<PageHeader
				title="Deployments"
				description="All application and compose deployments in one place."
			/>
			{summary ? (
				<Bento>
					<SummaryTile
						label="Running"
						dot="bg-status-deploying"
						value={summary.running}
						hint="Building or starting now"
						active={isActive("running", null)}
						onClick={() => applySummary("running", null)}
					/>
					<SummaryTile
						label="Succeeded"
						dot="bg-status-running"
						value={summary.succeeded}
						hint="In the last 24 hours"
						active={isActive("done", DAY_HOURS)}
						onClick={() => applySummary("done", DAY_HOURS)}
					/>
					<SummaryTile
						label="Failed"
						dot="bg-status-failed"
						value={
							<span className={cn(summary.failed > 0 && "text-status-failed")}>
								{summary.failed}
							</span>
						}
						hint="In the last 24 hours"
						active={isActive("error", DAY_HOURS)}
						onClick={() => applySummary("error", DAY_HOURS)}
					/>
				</Bento>
			) : isPending ? (
				<SummarySkeleton />
			) : null}
			<Tabs value={tab} onValueChange={setTab} className="w-full">
				<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<TabsList>
						<TabsTrigger value="deployments">Deployments</TabsTrigger>
						<TabsTrigger value="queue">Queue</TabsTrigger>
					</TabsList>
					{tab === "deployments" && <DeploymentFilters {...filters} />}
				</div>
				<TabsContent value="deployments" className="mt-0 pt-4">
					<ShowDeploymentsTable filters={filters} />
				</TabsContent>
				<TabsContent value="queue" className="mt-0 pt-4">
					<ShowQueueTable />
				</TabsContent>
			</Tabs>
		</PageContainer>
	);
}
