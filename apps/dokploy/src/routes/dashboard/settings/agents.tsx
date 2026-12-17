import { createFileRoute, redirect } from "@tanstack/react-router";
import { AgentsSettings } from "~/components/abhash/agents/agents-settings";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/agents")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member) throw redirect({ to: "/" });
	},
	loader: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData();
		// Service accounts and the assistant's rules are owner/admin-only,
		// custom roles included; everyone else sees only their own keys.
		if (member?.role !== "owner" && member?.role !== "admin") {
			await context.trpc.user.getPermissions.prefetch();
			return;
		}
		await Promise.all([
			context.trpc.user.getPermissions.prefetch(),
			context.trpc.agents.list.prefetch(),
			context.trpc.assistant.policy.get.prefetch(),
		]);
	},
	head: ({ matches }) => pageTitle(matches, "Agents"),
	component: AgentsSettings,
});
