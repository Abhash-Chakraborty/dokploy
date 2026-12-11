import { createFileRoute, redirect } from "@tanstack/react-router";

/** The vault moved to its own page; old links and bookmarks land there. */
export const Route = createFileRoute("/dashboard/settings/vault")({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	beforeLoad: ({ search }) => {
		throw redirect({
			to: "/dashboard/vault",
			search: { tab: search.tab === "providers" ? "providers" : undefined },
		});
	},
});
