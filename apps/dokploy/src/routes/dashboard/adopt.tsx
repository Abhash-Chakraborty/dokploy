import { createFileRoute, redirect } from "@tanstack/react-router";
import { AdoptPage } from "~/components/abhash/adopt/adopt-page";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/adopt")({
	validateSearch: (search: Record<string, unknown>): { server?: string } => ({
		server: typeof search.server === "string" ? search.server : undefined,
	}),
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.service.create) {
			throw redirect({ to: "/dashboard/servers" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Adopt containers"),
	component: AdoptPage,
});
