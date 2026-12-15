import { createFileRoute, redirect } from "@tanstack/react-router";
import { RestoreWizard } from "~/components/abhash/recovery/restore-wizard";
import { pageTitle } from "~/lib/head";

// Open while the server has no owner yet, or to its owner.
export const Route = createFileRoute("/restore")({
	beforeLoad: async ({ context }) => {
		const allowed = await context.trpc.recovery.canRestore
			.fetch()
			.catch(() => false);
		if (!allowed) throw redirect({ to: "/" });
	},
	head: ({ matches }) => pageTitle(matches, "Restore from a backup"),
	component: RestoreWizard,
});
