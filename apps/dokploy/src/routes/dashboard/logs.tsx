import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { LogsExplorer } from "~/components/abhash/logs/logs-explorer";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

const TABS = ["deployments", "containers", "dokploy"] as const;
type Tab = (typeof TABS)[number];

export const Route = createFileRoute("/dashboard/logs")({
	validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({
		tab: TABS.includes(search.tab as Tab) ? (search.tab as Tab) : undefined,
	}),
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.service.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Logs"),
	component: Page,
});

function Page() {
	const { tab = "deployments" } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	return (
		<PageContainer className="pb-10">
			<PageHeader
				title="Logs"
				description="Search build output, container logs and Dokploy's own log."
			/>
			<LogsExplorer
				tab={tab}
				onTab={(next) =>
					navigate({
						search: next === "deployments" ? {} : { tab: next as Tab },
						replace: true,
					})
				}
			/>
		</PageContainer>
	);
}
