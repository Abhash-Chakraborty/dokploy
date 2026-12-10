import { createFileRoute, redirect } from "@tanstack/react-router";

/** Merged into the Secrets page as a tab; the old URL still resolves. */
export const Route = createFileRoute("/dashboard/settings/secrets")({
	beforeLoad: () => {
		throw redirect({
			to: "/dashboard/settings/vault",
			search: { tab: "providers" },
		});
	},
});
