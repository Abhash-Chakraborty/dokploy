import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Sessions moved under Security & Devices, which is the single place for
 * account security (passkeys + active sessions). Kept as a redirect so
 * existing links and bookmarks still resolve.
 */
export const Route = createFileRoute("/dashboard/settings/sessions")({
	beforeLoad: () => {
		throw redirect({ to: "/dashboard/settings/devices" });
	},
});
