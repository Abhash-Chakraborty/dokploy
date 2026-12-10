import { createFileRoute, redirect } from "@tanstack/react-router";
import { ShowAnalytics } from "~/components/dashboard/analytics/show-analytics";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/analytics")({
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.service.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Analytics"),
	component: AnalyticsPage,
});

function AnalyticsPage() {
	return (
		<PageContainer className="pb-10">
			<PageHeader
				title="Analytics"
				description="Deployment trends and service composition across your projects."
			/>
			<ShowAnalytics />
		</PageContainer>
	);
}
