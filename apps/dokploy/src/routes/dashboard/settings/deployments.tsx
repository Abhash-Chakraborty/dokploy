import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { Workflow } from "lucide-react";
import { HostRoles } from "~/components/abhash/builds/host-roles";
import { RECORD_SPAN } from "~/components/dashboard/settings/record-tile";
import { BuildsConcurrency } from "~/components/dashboard/settings/servers/actions/builds-concurrency";
import { InfoTooltip } from "~/components/shared/info-tooltip";
import { Bento, SPAN } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { pageTitle } from "~/lib/head";
import { cn } from "~/lib/utils";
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

const tileClass = cn(
	RECORD_SPAN,
	"t-tile-enter flex min-w-0 flex-col justify-center rounded-xl border border-border/70 bg-card/40 px-4 py-1 transition-colors duration-100 hover:border-border",
);

function Page() {
	const { data: servers } = api.server.all.useQuery();
	const { data: user } = api.user.get.useQuery();
	const isAdmin = user?.role === "owner" || user?.role === "admin";

	return (
		<PageContainer>
			<PageHeader
				title="Builds"
				description="How many deployments may build at the same time on each server. Builds of the same service always run one after another."
				actions={
					<>
						{isAdmin && (
							<Button asChild variant="outline" size="sm">
								<Link to="/dashboard/settings/ci-runners">
									<Workflow className="size-4" />
									CI runners
								</Link>
							</Button>
						)}
						<InfoTooltip
							variant="warning"
							side="left"
							label="What raising this costs"
							content="Each concurrent build runs its own builder and image build, so raising this multiplies CPU, memory and disk use on the server. Set it to what the machine can actually handle: too high and builds exhaust memory and fail."
						/>
					</>
				}
			/>
			<Bento>
				<HostRoles />
				<div className={tileClass}>
					<BuildsConcurrency />
				</div>
				{servers?.map((server) => (
					<div key={server.serverId} className={tileClass}>
						<BuildsConcurrency serverId={server.serverId} label={server.name} />
					</div>
				))}
				{servers && servers.length === 0 && (
					<div
						className={cn(
							SPAN[8],
							"@[92rem]/bento:col-span-9",
							"flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-border/70 px-4 py-3",
						)}
					>
						<p className="text-[13px] text-muted-foreground">
							No remote servers yet. Each server you add gets its own limit
							here.
						</p>
						<Button asChild variant="outline" size="sm">
							<Link to="/dashboard/settings/servers">Add a server</Link>
						</Button>
					</div>
				)}
			</Bento>
		</PageContainer>
	);
}
