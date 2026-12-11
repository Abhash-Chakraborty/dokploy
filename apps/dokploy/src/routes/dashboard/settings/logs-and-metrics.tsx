import { createFileRoute, redirect } from "@tanstack/react-router";
import { ShowLogDrains } from "~/components/dashboard/settings/log-drains/show-log-drains";
import { ShowServers } from "~/components/dashboard/settings/logs-and-metrics/show-servers";
import { ShowTelemetryProviders } from "~/components/dashboard/settings/logs-and-metrics/show-telemetry-providers";
import { PageContainer } from "~/components/shared/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { pageTitle } from "~/lib/head";

type Tab = "providers" | "drains";

export const Route = createFileRoute("/dashboard/settings/logs-and-metrics")({
	validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({
		tab: search.tab === "drains" ? "drains" : undefined,
	}),
	beforeLoad: async ({ context }) => {
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if ((user?.role ?? "member") === "member") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.settings.isCloud.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Logs & metrics"),
	component: Page,
});

function Page() {
	const { tab = "providers" } = Route.useSearch();
	const navigate = Route.useNavigate();
	return (
		<Tabs
			value={tab}
			onValueChange={(next) =>
				navigate({
					search: next === "drains" ? { tab: "drains" } : {},
					replace: true,
				})
			}
			className="pt-2"
		>
			<TabsList>
				<TabsTrigger value="providers">Providers</TabsTrigger>
				<TabsTrigger value="drains">Log drains</TabsTrigger>
			</TabsList>
			<TabsContent value="providers" className="mt-0">
				<PageContainer>
					<ShowTelemetryProviders />
					<ShowServers />
				</PageContainer>
			</TabsContent>
			<TabsContent value="drains" className="mt-0">
				<ShowLogDrains />
			</TabsContent>
		</Tabs>
	);
}
