import { createFileRoute, redirect } from "@tanstack/react-router";
import { ContainerFreeMonitoring } from "~/components/dashboard/monitoring/free/container/show-free-container-monitoring";
import { AgentHostMonitoring } from "~/components/dashboard/monitoring/history/agent-monitoring";
import { SetupMonitoring } from "~/components/dashboard/settings/servers/setup-monitoring";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Card } from "~/components/ui/card";
import { api } from "~/utils/api";

export const Route = createFileRoute("/dashboard/monitoring")({
	beforeLoad: async ({ context }) => {
		if (await context.trpc.settings.isCloud.ensureData()) {
			throw redirect({ to: "/dashboard/home" });
		}
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (!permissions?.monitoring.read || !permissions.docker.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	component: Dashboard,
});

function Dashboard() {
	const { data: me } = api.user.get.useQuery();
	const isAdmin = me?.role === "owner" || me?.role === "admin";
	return (
		<PageContainer className="pb-10">
			<PageHeader
				title="Monitoring"
				description="Live container and server metrics."
			/>
			<ContainerFreeMonitoring appName="dokploy" hideHeader />
			<AgentHostMonitoring />
			{isAdmin && (
				<Card>
					<SetupMonitoring />
				</Card>
			)}
		</PageContainer>
	);
}
