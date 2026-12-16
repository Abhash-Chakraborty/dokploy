import { createFileRoute, redirect } from "@tanstack/react-router";
import { EnginesPage } from "~/components/abhash/engines/engines-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/engines")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		// The routers behind this page are owner/admin-only, custom roles included.
		if (member?.role !== "owner" && member?.role !== "admin") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.engines.catalog.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Databases and services"),
	component: EnginesPage,
});
