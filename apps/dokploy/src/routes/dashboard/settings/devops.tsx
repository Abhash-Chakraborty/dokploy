import { createFileRoute, redirect } from "@tanstack/react-router";
import { DevopsSettings } from "~/components/abhash/devops/devops-settings";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/devops")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member) throw redirect({ to: "/" });
	},
	loader: async ({ context }) => {
		await Promise.all([
			context.trpc.devops.mine.prefetch(),
			context.trpc.devops.areas.prefetch(),
		]);
	},
	head: ({ matches }) => pageTitle(matches, "DevOps access"),
	component: DevopsSettings,
});
