import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { WebDomain } from "~/components/dashboard/settings/web-domain";
import { WebServer } from "~/components/dashboard/settings/web-server";
import { PageContainer } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/server")({
	beforeLoad: async ({ context }) => {
		const isCloud = await context.trpc.settings.isCloud.ensureData();
		if (isCloud) {
			throw redirect({ to: "/dashboard/home" });
		}
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if ((user?.role ?? "member") === "member") {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Server"),
	component: Page,
});

function Page() {
	return (
		<PageContainer>
			<WebServer />
			<WebDomain />
			<p className="border-t border-border/70 pt-6 text-[13px] text-muted-foreground">
				Backups of Dokploy itself are on the{" "}
				<Link
					to="/dashboard/backups"
					hash="dokploy-backups"
					className="text-foreground underline underline-offset-4"
				>
					Backups
				</Link>{" "}
				page, next to every other backup. Host checks (Docker, Swarm, Traefik)
				are on{" "}
				<Link
					to="/dashboard/system-health"
					className="text-foreground underline underline-offset-4"
				>
					System health
				</Link>
				.
			</p>
		</PageContainer>
	);
}
