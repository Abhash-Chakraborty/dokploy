import { createFileRoute, redirect } from "@tanstack/react-router";
import { MeshSettings } from "~/components/abhash/mesh/mesh-settings";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/secure-network")({
	beforeLoad: async ({ context }) => {
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		// The routers behind this page are owner/admin-only, custom roles included.
		if (member?.role !== "owner" && member?.role !== "admin") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.mesh.list.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Secure network"),
	component: MeshSettings,
});
