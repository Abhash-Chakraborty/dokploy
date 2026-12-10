import { createFileRoute, redirect } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { ContainerFreeMonitoring } from "~/components/dashboard/monitoring/free/container/show-free-container-monitoring";
import { ShowPaidMonitoring } from "~/components/dashboard/monitoring/paid/servers/show-paid-monitoring";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { api } from "~/utils/api";

const BASE_URL = "http://localhost:3001/metrics";

const DEFAULT_TOKEN = "metrics";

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
	const [toggleMonitoring, _setToggleMonitoring] = useLocalStorage(
		"monitoring-enabled",
		false,
	);

	const { data: monitoring, isPending } = api.user.getMetricsToken.useQuery();
	return (
		<PageContainer className="pb-10">
			<PageHeader
				title="Monitoring"
				description="Live container and server metrics."
			/>
			{isPending ? (
				<div className="rounded-xl flex px-4 min-h-[50vh] justify-center items-center gap-2 text-muted-foreground bg-muted/40">
					Loading...
					<Loader2 className="h-4 w-4 animate-spin" />
				</div>
			) : toggleMonitoring ? (
				<div>
					<ShowPaidMonitoring
						BASE_URL={
							process.env.NODE_ENV === "production"
								? `http://${monitoring?.serverIp}:${monitoring?.metricsConfig?.server?.port}/metrics`
								: BASE_URL
						}
						token={
							process.env.NODE_ENV === "production"
								? monitoring?.metricsConfig?.server?.token
								: DEFAULT_TOKEN
						}
					/>
				</div>
			) : (
				<ContainerFreeMonitoring appName="dokploy" hideHeader />
			)}
		</PageContainer>
	);
}
