import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
	DeploymentFilters,
	ShowDeploymentsTable,
} from "~/components/dashboard/deployments/show-deployments-table";
import { ShowQueueTable } from "~/components/dashboard/deployments/show-queue-table";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { pageTitle } from "~/lib/head";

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
	const filters = {
		globalFilter,
		setGlobalFilter,
		statusFilter,
		setStatusFilter,
		typeFilter,
		setTypeFilter,
	};

	const setTab = (value: string) => {
		if (!isValidTab(value)) return;
		navigate({ search: { tab: value }, replace: true });
	};

	return (
		<PageContainer>
			<PageHeader
				title="Deployments"
				description="All application and compose deployments in one place."
			/>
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
