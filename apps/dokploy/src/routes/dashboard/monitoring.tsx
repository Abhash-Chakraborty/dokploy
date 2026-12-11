import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChartSkeleton } from "~/components/dashboard/analytics/observe-ui";
import { ContainerFreeMonitoring } from "~/components/dashboard/monitoring/free/container/show-free-container-monitoring";
import { ShowPaidMonitoring } from "~/components/dashboard/monitoring/paid/servers/show-paid-monitoring";
import { Bento } from "~/components/shared/layout";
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
				<Bento>
					<ChartSkeleton meter />
					<ChartSkeleton meter />
					<ChartSkeleton meter />
					<ChartSkeleton />
					<ChartSkeleton />
					<ChartSkeleton />
				</Bento>
			) : toggleMonitoring ? (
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
			) : (
				<ContainerFreeMonitoring appName="dokploy" hideHeader />
			)}
		</PageContainer>
	);
}
