import { createFileRoute, redirect } from "@tanstack/react-router";
import { GrantedServers } from "~/components/abhash/servers/granted-servers";
import { ShowServers } from "~/components/dashboard/settings/servers/show-servers";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

export const Route = createFileRoute("/dashboard/servers")({
	validateSearch: (
		search: Record<string, unknown>,
	): { success?: boolean; terminal?: string } => ({
		success:
			search.success === true || search.success === "true" ? true : undefined,
		terminal: typeof search.terminal === "string" ? search.terminal : undefined,
	}),
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.server.read) {
			const granted = await context.trpc.server.granted
				.ensureData()
				.catch(() => []);
			if (granted.length === 0) {
				throw redirect({ to: "/dashboard/home" });
			}
		}
	},
	loader: async ({ context }) => {
		await context.trpc.settings.isCloud.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Servers"),
	component: Page,
});

function Page() {
	const { data: permissions } = api.user.getPermissions.useQuery();
	if (permissions && !permissions.server.read) return <GrantedServers />;
	return <ShowServers />;
}
