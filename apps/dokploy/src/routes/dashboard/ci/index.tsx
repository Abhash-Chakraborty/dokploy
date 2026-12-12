import { createFileRoute, redirect } from "@tanstack/react-router";
import { CI_TABS, CiPage, type CiTab } from "~/components/abhash/ci/ci-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/ci/")({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.deployment.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "CI"),
	component: CiRoute,
});

function CiRoute() {
	const { tab } = Route.useSearch();
	const current: CiTab = CI_TABS.includes(tab as CiTab)
		? (tab as CiTab)
		: "runs";
	return <CiPage tab={current} />;
}
