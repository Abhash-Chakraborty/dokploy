import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { ShowOverviewDomains } from "~/components/dashboard/overview/show-overview-domains";
import { ShowOverviewServices } from "~/components/dashboard/overview/show-overview-services";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { api } from "~/utils/api";

const DEFAULT_TAB = "services";

export const Route = createFileRoute("/dashboard/overview")({
	validateSearch: (
		search: Record<string, unknown>,
	): { tab?: string; subtab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
		subtab: typeof search.subtab === "string" ? search.subtab : undefined,
	}),
	beforeLoad: async ({ context, search }) => {
		// Deployments moved to their own page; keep old links working.
		if (search.tab === "deployments") {
			throw redirect({
				to: "/dashboard/deployments",
				search: search.subtab === "queue" ? { tab: "queue" } : {},
			});
		}
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.service.read) {
			throw redirect({ to: "/" });
		}
	},
	component: Overview,
});

function Overview() {
	const { tab: queryTab = DEFAULT_TAB } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canSeeDomains = !!permissions?.domain.read;

	const activeTab =
		queryTab === "domains" && !canSeeDomains ? DEFAULT_TAB : queryTab;

	const setTab = (value: string) => {
		navigate({
			search: ({ tab: _current, subtab: _subtab, ...prev }) =>
				value === DEFAULT_TAB ? prev : { ...prev, tab: value },
			replace: true,
		});
	};

	return (
		<PageContainer>
			<PageHeader
				title="All services"
				description="Every service and domain you can reach, in one place."
			/>
			<Tabs value={activeTab} onValueChange={setTab}>
				<TabsList>
					<TabsTrigger value="services">Services</TabsTrigger>
					{canSeeDomains && <TabsTrigger value="domains">Domains</TabsTrigger>}
				</TabsList>
				<TabsContent value="services">
					<ShowOverviewServices />
				</TabsContent>
				{canSeeDomains && (
					<TabsContent value="domains">
						<ShowOverviewDomains />
					</TabsContent>
				)}
			</Tabs>
		</PageContainer>
	);
}
