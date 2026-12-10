import { createFileRoute, redirect } from "@tanstack/react-router";
import { FirewallSettings } from "~/components/abhash/firewall/firewall-settings";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/firewall")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member || member.role === "member") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.firewall.list.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Firewall"),
	component: Page,
});

function Page() {
	return (
		<div className="flex w-full flex-col gap-4">
			<FirewallSettings />
		</div>
	);
}
