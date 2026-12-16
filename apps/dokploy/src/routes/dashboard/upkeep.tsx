import { createFileRoute, redirect } from "@tanstack/react-router";
import { UpkeepPage } from "~/components/abhash/upkeep/upkeep-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/upkeep")({
	beforeLoad: async ({ context }) => {
		// Every call behind this page is owner/admin-only.
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if (user?.role !== "owner" && user?.role !== "admin") {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Upkeep"),
	component: UpkeepPage,
});
