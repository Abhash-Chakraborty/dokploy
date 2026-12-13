import { createFileRoute, redirect } from "@tanstack/react-router";
import { NetworkPage } from "~/components/abhash/network/network-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/network")({
	validateSearch: (
		search: Record<string, unknown>,
	): { tab?: string; network?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
		// Another active network than the preferred one, by id.
		network: typeof search.network === "string" ? search.network : undefined,
	}),
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member || member.role === "member") {
			throw redirect({ to: "/" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Network"),
	component: NetworkPage,
});
