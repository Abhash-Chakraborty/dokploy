import { createFileRoute, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { DevopsLocked } from "~/components/abhash/devops/devops-request";
import { PageHeader } from "~/components/shared/page-header";
import { TerminalView } from "~/components/shared/terminal-view";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/terminals")({
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.server.terminal) {
			throw redirect({ to: "/" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Terminals"),
	component: Terminals,
});

function Terminals() {
	const [serverId, setServerId] = useState<string>("local");
	return (
		// Exactly the space under the top bar (3rem) and inside the page's
		// padding (0.5rem top; -mb-6 trims the 2.5rem bottom to 1rem), so only the
		// terminal scrolls.
		<div className="-mb-6 flex h-[calc(100dvh-4.5rem)] min-h-0 w-full flex-col gap-2">
			<PageHeader
				title="Terminal"
				description="A shell on this server or on a connected server."
				className="shrink-0"
			/>
			<DevopsLocked area="shell">
				<TerminalView
					serverId={serverId}
					onServerChange={setServerId}
					fillHeight
				/>
			</DevopsLocked>
		</div>
	);
}
