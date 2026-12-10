import { createFileRoute, redirect } from "@tanstack/react-router";
import { ShowServers } from "~/components/dashboard/settings/logs-and-metrics/show-servers";
import { ShowTelemetryProviders } from "~/components/dashboard/settings/logs-and-metrics/show-telemetry-providers";
import { PageContainer } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/logs-and-metrics")({
	beforeLoad: async ({ context }) => {
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if ((user?.role ?? "member") === "member") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.settings.isCloud.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Logs & Metrics"),
	component: Page,
});

function Page() {
	return (
		<PageContainer>
			<ShowTelemetryProviders />
			<ShowServers />
		</PageContainer>
	);
}
