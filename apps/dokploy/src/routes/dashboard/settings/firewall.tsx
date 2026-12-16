import { createFileRoute, redirect } from "@tanstack/react-router";
import { FirewallSettings } from "~/components/abhash/firewall/firewall-settings";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/firewall")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		// The routers behind this page are owner/admin-only, custom roles included.
		if (member?.role !== "owner" && member?.role !== "admin") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.firewall.list.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Firewall"),
	component: FirewallSettings,
});
