import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { HostCrontab } from "~/components/abhash/fleet/host-crontab";
import { ShowSchedules } from "~/components/dashboard/application/schedules/show-schedules";
import { ShowAllSchedules } from "~/components/dashboard/schedules/show-all-schedules";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ServerFilter } from "~/components/shared/server-filter";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { pageTitle } from "~/lib/head";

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
	const tab: Tab = TABS.includes(requested as Tab) ? (requested as Tab) : "all";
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
				title="Automation"
				description="Every scheduled job in this organization, across projects, servers and the Dokploy host."
			/>
			<Tabs value={tab} onValueChange={setTab} className="w-full">
				<ServerFilter
					hidePicker={tab === "all"}
					leading={
						<TabsList variant="line">
							<TabsTrigger value="all">All schedules</TabsTrigger>
							<TabsTrigger value="host">Host schedules</TabsTrigger>
							<TabsTrigger value="cron">Server cron</TabsTrigger>
						</TabsList>
					}
				>
					{(serverId) => (
						<>
							<TabsContent value="all">
								<ShowAllSchedules />
							</TabsContent>
							<TabsContent value="host">
								<ShowSchedules
									scheduleType={serverId ? "server" : "dokploy-server"}
									id={serverId ?? "dokploy-server"}
								/>
							</TabsContent>
							<TabsContent value="cron">
								{serverId ? (
									<HostCrontab serverId={serverId} />
								) : (
									<div className="flex h-40 flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
										<span>Pick a server to see its crontabs.</span>
										<span className="max-w-md text-xs">
											This Dokploy host is not in the list: Dokploy runs in a
											container, so the crontab it can read is the container's,
											not the machine's. Add the machine as a server — over SSH
											to itself — and it appears here and in the command centre
											like any other.
										</span>
										<Link
											to="/dashboard/settings/servers"
											className="text-xs underline"
										>
											Add this machine as a server
										</Link>
									</div>
								)}
							</TabsContent>
						</>
					)}
				</ServerFilter>
			</Tabs>
		</PageContainer>
	);
}
