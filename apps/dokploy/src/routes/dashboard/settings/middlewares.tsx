import { createFileRoute, redirect } from "@tanstack/react-router";
import { MiddlewaresPage } from "~/components/abhash/middlewares/middlewares-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/middlewares")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		// The routers behind this page are owner/admin-only, custom roles included.
		if (member?.role !== "owner" && member?.role !== "admin") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.middlewares.list.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Middlewares"),
	component: MiddlewaresPage,
});
