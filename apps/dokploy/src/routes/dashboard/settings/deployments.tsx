import { createFileRoute, redirect } from "@tanstack/react-router";
import { BuildsConcurrency } from "~/components/dashboard/settings/servers/actions/builds-concurrency";
import { InfoTooltip } from "~/components/shared/info-tooltip";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

export const Route = createFileRoute("/dashboard/settings/deployments")({
	beforeLoad: async ({ context }) => {
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if ((user?.role ?? "member") === "member") {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
		// Concurrent builds is a self-hosted feature only.
		const isCloud = await context.trpc.settings.isCloud.ensureData();
		if (isCloud) {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.server.all.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Builds"),
	component: Page,
});

function Page() {
	const { data: servers } = api.server.all.useQuery();

	return (
		<PageContainer>
			<PageHeader
				title="Builds"
				description="How many deployments may build at the same time on each server. Builds of the same service always run one after another."
				actions={
					<InfoTooltip
						variant="warning"
						side="left"
						label="What raising this costs"
						content="Each concurrent build runs its own builder and image build, so raising this multiplies CPU, memory and disk use on the server. Set it to what the machine can actually handle: too high and builds exhaust memory and fail."
					/>
				}
			/>
			<div className="flex flex-col gap-6">
				<div className="flex flex-col gap-2">
					<p className="text-sm font-medium text-muted-foreground">
						Dokploy Server
					</p>
					<BuildsConcurrency />
				</div>

				<div className="flex flex-col gap-2">
					<p className="text-sm font-medium text-muted-foreground">
						Remote Servers
					</p>
					{servers && servers.length > 0 ? (
						<div className="flex flex-col gap-3">
							{servers.map((server) => (
								<BuildsConcurrency
									key={server.serverId}
									serverId={server.serverId}
									label={server.name}
								/>
							))}
						</div>
					) : (
						<p className="text-sm text-muted-foreground text-center py-10">
							No remote servers added yet.
						</p>
					)}
				</div>
			</div>
		</PageContainer>
	);
}
