import { createFileRoute, redirect } from "@tanstack/react-router";
import { ShowAbhashAuditLogs } from "~/components/abhash/audit-logs/show-audit-logs";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/audit-logs")({
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.auditLog.read) {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Audit Logs"),
	component: Page,
});

function Page() {
	return (
		<div className="flex flex-col gap-4 w-full">
			<ShowAbhashAuditLogs />
		</div>
	);
}
