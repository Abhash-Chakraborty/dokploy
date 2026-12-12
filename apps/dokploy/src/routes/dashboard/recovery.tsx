import { createFileRoute, redirect } from "@tanstack/react-router";
import { RecoveryPage } from "~/components/abhash/upkeep/recovery-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/recovery")({
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.server.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Recovery"),
	component: RecoveryPage,
});
