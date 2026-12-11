import { createFileRoute, redirect } from "@tanstack/react-router";

/** Merged into the Vault page as a tab; the old URL still resolves. */
export const Route = createFileRoute("/dashboard/settings/secrets")({
	beforeLoad: () => {
		throw redirect({
			to: "/dashboard/vault",
			search: { tab: "providers" },
		});
	},
});
