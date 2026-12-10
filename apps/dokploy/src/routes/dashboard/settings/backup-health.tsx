import { createFileRoute, redirect } from "@tanstack/react-router";

// Restic repositories and drills moved to the Backups page; old links to the
// repositories tab land on its snapshots tab.
export const Route = createFileRoute("/dashboard/settings/backup-health")({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	beforeLoad: ({ search }) => {
		throw redirect({
			to: "/dashboard/backups",
			search: search.tab === "repositories" ? { tab: "snapshots" } : {},
		});
	},
});
