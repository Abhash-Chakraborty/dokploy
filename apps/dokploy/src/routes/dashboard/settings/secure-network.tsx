import { createFileRoute, redirect } from "@tanstack/react-router";
import { MeshSettings } from "~/components/abhash/mesh/mesh-settings";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/secure-network")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (!member || member.role === "member") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.mesh.list.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Secure network"),
	component: Page,
});

function Page() {
	return (
		<div className="flex w-full flex-col gap-4">
			<MeshSettings />
		</div>
	);
}
