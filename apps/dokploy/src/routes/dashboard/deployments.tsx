import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import {
	DeploymentFilters,
	ShowDeploymentsTable,
} from "~/components/dashboard/deployments/show-deployments-table";
import { ShowQueueTable } from "~/components/dashboard/deployments/show-queue-table";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { pageTitle } from "~/lib/head";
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
	const { data: deployments } = api.deployment.allCentralized.useQuery(
		undefined,
		{
			refetchInterval: refreshMs,
		},
	);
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

	const description = !summary
		? "All application and compose deployments in one place."
		: [
				summary.running ? `${summary.running} running now` : null,
				summary.succeeded + summary.failed === 0
					? "No deployments in the last 24 hours"
					: `${summary.succeeded} succeeded${summary.failed ? `, ${summary.failed} failed` : ""} in the last 24 hours`,
			]
				.filter(Boolean)
				.join(" · ");

	return (
		<PageContainer>
			<PageHeader title="Deployments" description={description} />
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
