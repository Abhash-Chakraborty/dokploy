import { createFileRoute, redirect } from "@tanstack/react-router";

// S3 destinations are the Storage tab of the Backups page now.
export const Route = createFileRoute("/dashboard/settings/destinations")({
	beforeLoad: () => {
		throw redirect({ to: "/dashboard/backups", search: { tab: "storage" } });
	},
});
