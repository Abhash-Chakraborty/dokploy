import { createFileRoute, redirect } from "@tanstack/react-router";
import { UpkeepPage } from "~/components/abhash/upkeep/upkeep-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/upkeep")({
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.server.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Upkeep"),
	component: UpkeepPage,
});
