import { createFileRoute, redirect } from "@tanstack/react-router";
import { ShowSystemHealth } from "~/components/dashboard/system-health/show-system-health";
import { PageContainer } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/system-health")({
	beforeLoad: async ({ context }) => {
		// The probes this page composes all run against a real host, so it is not
		// meaningful in cloud. Mirrors the sidebar gate.
		const isCloud = await context.trpc.settings.isCloud.ensureData();
		if (isCloud) {
			throw redirect({ to: "/dashboard/home" });
		}
		// Most of its probes are owner/admin-only on the server.
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if (user?.role !== "owner" && user?.role !== "admin") {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "System health"),
	component: SystemHealthPage,
});

function SystemHealthPage() {
	return (
		<PageContainer className="pb-10">
			<ShowSystemHealth />
		</PageContainer>
	);
}
