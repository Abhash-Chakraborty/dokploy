import { createFileRoute, redirect } from "@tanstack/react-router";

// Every backup is listed on the Backups page now.
export const Route = createFileRoute("/dashboard/settings/backups")({
	beforeLoad: () => {
		throw redirect({ to: "/dashboard/backups" });
	},
});
