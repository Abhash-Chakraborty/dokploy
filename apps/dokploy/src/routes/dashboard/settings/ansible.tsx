import { createFileRoute, redirect } from "@tanstack/react-router";
import { AnsibleRuns } from "~/components/abhash/ansible/ansible-runs";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/ansible")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		// The routers behind this page are owner/admin-only, custom roles included.
		if (member?.role !== "owner" && member?.role !== "admin") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.ansible.projects.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Ansible"),
	component: AnsibleRuns,
});
