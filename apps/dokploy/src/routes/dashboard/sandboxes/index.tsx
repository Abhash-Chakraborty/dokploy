import { createFileRoute, redirect } from "@tanstack/react-router";
import { AddSandbox } from "~/components/dashboard/sandbox/add-sandbox";
import { ShowSandboxes } from "~/components/dashboard/sandbox/show-sandboxes";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ServerFilter } from "~/components/shared/server-filter";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

export const Route = createFileRoute("/dashboard/sandboxes/")({
	validateSearch: (search: Record<string, unknown>): { serverId?: string } => ({
		serverId: typeof search.serverId === "string" ? search.serverId : undefined,
	}),
	loader: async ({ context }) => {
		const sandboxes = await context.trpc.sandbox.list.fetch().catch(() => null);
		if (!sandboxes) {
			throw redirect({ to: "/" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Sandboxes"),
	component: SandboxesPage,
});

function SandboxesPage() {
	const { data: permissions } = api.user.getPermissions.useQuery();

	return (
		<ServerFilter inlinePicker>
			{(serverId, picker) => (
				<PageContainer className="pb-10">
					<PageHeader
						title="Sandboxes"
						description="Short-lived containers for agents and automations."
						actions={
							<div className="flex flex-wrap items-center gap-2">
								{picker}
								{permissions?.sandbox.create && (
									<AddSandbox serverId={serverId} />
								)}
							</div>
						}
					/>
					<ShowSandboxes serverId={serverId} />
				</PageContainer>
			)}
		</ServerFilter>
	);
}
