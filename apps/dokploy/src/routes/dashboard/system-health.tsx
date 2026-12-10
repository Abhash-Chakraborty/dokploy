import { createFileRoute, redirect } from "@tanstack/react-router";
import { ShowSystemHealth } from "~/components/dashboard/system-health/show-system-health";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/system-health")({
	beforeLoad: async ({ context }) => {
		// The probes this page composes all run against a real host, so it is not
		// meaningful in cloud. Mirrors the sidebar gate.
		const isCloud = await context.trpc.settings.isCloud.ensureData();
		if (isCloud) {
			throw redirect({ to: "/dashboard/home" });
		}
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.docker.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "System Health"),
	component: SystemHealthPage,
});

function SystemHealthPage() {
	return (
		<PageContainer className="pb-10">
			<PageHeader
				title="System Health"
				description="Docker, Traefik, Postgres, storage and fleet reachability in one place."
			/>
			<ShowSystemHealth />
		</PageContainer>
	);
}
