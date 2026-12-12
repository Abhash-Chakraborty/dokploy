import { createFileRoute, redirect } from "@tanstack/react-router";
import { DatabasePoolPage } from "~/components/abhash/scale/database-pool-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/database-pool")({
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.server.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Database pool"),
	component: DatabasePoolPage,
});
