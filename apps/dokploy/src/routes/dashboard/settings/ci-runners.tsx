import { createFileRoute, redirect } from "@tanstack/react-router";
import { CiRunnersPage } from "~/components/abhash/ci/ci-runners";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/ci-runners")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member || (member.role !== "owner" && member.role !== "admin")) {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
		const isCloud = await context.trpc.settings.isCloud.ensureData();
		if (isCloud) throw redirect({ to: "/dashboard/settings/profile" });
	},
	head: ({ matches }) => pageTitle(matches, "CI runners"),
	component: CiRunnersPage,
});
