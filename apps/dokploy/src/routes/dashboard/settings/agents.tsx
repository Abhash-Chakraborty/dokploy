import { createFileRoute, redirect } from "@tanstack/react-router";
import { AgentsSettings } from "~/components/abhash/agents/agents-settings";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/agents")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member || member.role === "member") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await Promise.all([
			context.trpc.agents.list.prefetch(),
			context.trpc.assistant.policy.get.prefetch(),
		]);
	},
	head: ({ matches }) => pageTitle(matches, "Agents"),
	component: AgentsSettings,
});
