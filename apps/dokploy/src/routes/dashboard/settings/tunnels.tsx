import { createFileRoute, redirect } from "@tanstack/react-router";
import { ShowCloudflareTunnels } from "~/components/dashboard/settings/tunnels/show-cloudflare-tunnels";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/tunnels")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (member?.role !== "owner" && member?.role !== "admin") {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Tunnels"),
	component: Page,
});

function Page() {
	return (
		<div className="flex flex-col gap-4 w-full">
			<ShowCloudflareTunnels />
		</div>
	);
}
