import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { Server } from "lucide-react";
import { HostCrontab } from "~/components/abhash/fleet/host-crontab";
import { ShowSchedules } from "~/components/dashboard/application/schedules/show-schedules";
import { ShowAllSchedules } from "~/components/dashboard/schedules/show-all-schedules";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ServerFilter } from "~/components/shared/server-filter";
import { Button } from "~/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

const TABS = ["all", "host", "cron"] as const;
type Tab = (typeof TABS)[number];

export const Route = createFileRoute("/dashboard/schedules")({
	validateSearch: (
		search: Record<string, unknown>,
	): { serverId?: string; tab?: string } => ({
		serverId: typeof search.serverId === "string" ? search.serverId : undefined,
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	beforeLoad: async ({ context }) => {
		// Gate on schedule.read so a custom role granted that permission is not
		// bounced by a bare owner/admin check. Host-level schedules stay restricted
		// inside the router, which re-checks owner/admin for those rows.
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.schedule.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Schedules"),
	component: SchedulesPage,
});

function SchedulesPage() {
	const { tab: requested } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { data: auth } = api.user.get.useQuery();
	// Host schedules and server crontabs are owner/admin-only on the server.
	const isAdmin = auth?.role === "owner" || auth?.role === "admin";
	const tab: Tab =
		TABS.includes(requested as Tab) && (isAdmin || requested === "all")
			? (requested as Tab)
			: "all";
	const setTab = (value: string) => {
		navigate({
			search: ({ tab: _current, ...prev }) =>
				value === "all" ? prev : { ...prev, tab: value },
			replace: true,
		});
	};

	return (
		<PageContainer className="pb-10">
			<PageHeader
				title="Schedules"
				description="Every scheduled job in this organization, across projects, servers and the Dokploy host."
			/>
			<Tabs value={tab} onValueChange={setTab} className="w-full">
				<ServerFilter
					hidePicker={tab === "all"}
					leading={
						<TabsList variant="line">
							<TabsTrigger value="all">All schedules</TabsTrigger>
							{isAdmin && (
								<>
									<TabsTrigger value="host">Host schedules</TabsTrigger>
									<TabsTrigger value="cron">Server cron</TabsTrigger>
								</>
							)}
						</TabsList>
					}
				>
					{(serverId) => (
						<>
							<TabsContent value="all">
								<ShowAllSchedules />
							</TabsContent>
							{isAdmin && (
								<TabsContent value="host">
									<ShowSchedules
										scheduleType={serverId ? "server" : "dokploy-server"}
										id={serverId ?? "dokploy-server"}
									/>
								</TabsContent>
							)}
							{isAdmin && (
								<TabsContent value="cron">
									{serverId ? (
										<HostCrontab serverId={serverId} />
									) : (
										<EmptyState
											icon={Server}
											title="Pick a server to see its crontabs"
											description="This Dokploy host isn't in the list: Dokploy runs in a container, so the crontab it can read is the container's, not the machine's. Add the machine as a server, over SSH to itself, and it shows up here and on the Servers page like any other."
											action={
												<Button asChild variant="secondary">
													<Link to="/dashboard/servers">
														Add this machine as a server
													</Link>
												</Button>
											}
										/>
									)}
								</TabsContent>
							)}
						</>
					)}
				</ServerFilter>
			</Tabs>
		</PageContainer>
	);
}
