import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { lazy, Suspense } from "react";
import { ShowDnsRecords } from "~/components/dashboard/settings/dns/show-dns-records";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

const CloudflareCaching = lazy(() =>
	import("~/components/abhash/cloudflare/cloudflare-caching").then((m) => ({
		default: m.CloudflareCaching,
	})),
);

export const Route = createFileRoute(
	"/dashboard/settings/dns/$dnsProviderId/$zoneId",
)({
	beforeLoad: async ({ context }) => {
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if ((user?.role ?? "member") === "member") {
			throw redirect({ to: "/" });
		}
	},
	loader: async ({ context }) => {
		await context.trpc.settings.isCloud.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "DNS Providers"),
	component: Page,
});

function Page() {
	const { dnsProviderId, zoneId } = Route.useParams();
	const { data: provider } = api.dnsProvider.one.useQuery({ dnsProviderId });
	const { data: zones } = api.dnsProvider.listZones.useQuery({ dnsProviderId });
	if (provider && provider.providerType !== "cloudflare") {
		return <ShowDnsRecords dnsProviderId={dnsProviderId} zoneId={zoneId} />;
	}
	const zoneName = zones?.find((zone) => zone.id === zoneId)?.name ?? "";
	return (
		<PageContainer>
			<PageHeader
				title={
					<span className="flex items-center gap-2">
						<Link
							to="/dashboard/settings/dns/$dnsProviderId"
							params={{ dnsProviderId }}
							className="text-muted-foreground hover:text-foreground"
							aria-label="Back to zones"
						>
							<ArrowLeft className="size-5" />
						</Link>
						{zoneName || "Zone"}
					</span>
				}
				description={`Through ${provider?.name ?? "Cloudflare"}. Changes go straight to Cloudflare.`}
			/>
			<Tabs defaultValue="records" className="gap-6">
				<TabsList>
					<TabsTrigger value="records">DNS records</TabsTrigger>
					<TabsTrigger value="caching">Caching</TabsTrigger>
				</TabsList>
				<TabsContent value="records">
					<ShowDnsRecords
						dnsProviderId={dnsProviderId}
						zoneId={zoneId}
						embedded
					/>
				</TabsContent>
				<TabsContent value="caching">
					<Suspense fallback={null}>
						<CloudflareCaching
							dnsProviderId={dnsProviderId}
							zoneId={zoneId}
							zoneName={zoneName}
						/>
					</Suspense>
				</TabsContent>
			</Tabs>
		</PageContainer>
	);
}
