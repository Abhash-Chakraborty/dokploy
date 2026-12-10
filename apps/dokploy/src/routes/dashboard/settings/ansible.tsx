import { createFileRoute, redirect } from "@tanstack/react-router";
import { AnsibleRuns } from "~/components/abhash/ansible/ansible-runs";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/ansible")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member || member.role === "member") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.ansible.projects.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Ansible"),
	component: Page,
});

function Page() {
	return (
		<div className="flex w-full flex-col gap-4">
			<AnsibleRuns />
		</div>
	);
}
