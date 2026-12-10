import { createFileRoute, redirect } from "@tanstack/react-router";
import { PlatformDefaultsForm } from "~/components/abhash/defaults/platform-defaults-form";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/defaults")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member || (member.role !== "owner" && member.role !== "admin")) {
			throw redirect({ to: "/" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Defaults"),
	component: PlatformDefaultsForm,
});
