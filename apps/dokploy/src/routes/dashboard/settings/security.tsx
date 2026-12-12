import { createFileRoute, redirect } from "@tanstack/react-router";
import { SecurityPage } from "~/components/abhash/security/security-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/security")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member || (member.role !== "owner" && member.role !== "admin")) {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
		const isCloud = await context.trpc.settings.isCloud.ensureData();
		if (isCloud) throw redirect({ to: "/dashboard/settings/profile" });
	},
	head: ({ matches }) => pageTitle(matches, "Security"),
	component: SecurityPage,
});
