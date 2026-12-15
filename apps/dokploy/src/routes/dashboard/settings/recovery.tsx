import { createFileRoute, redirect } from "@tanstack/react-router";
import { RecoverySettings } from "~/components/abhash/recovery/recovery-settings";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/recovery")({
	beforeLoad: async ({ context }) => {
		const isCloud = await context.trpc.settings.isCloud.ensureData();
		if (isCloud) throw redirect({ to: "/dashboard/home" });
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if (user?.role !== "owner" && user?.role !== "admin") {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Recovery"),
	component: RecoverySettings,
});
