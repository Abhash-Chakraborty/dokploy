import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { VaultSettings } from "~/components/abhash/vault/vault-settings";
import { ShowVaultProviders } from "~/components/dashboard/settings/vault/show-vault-providers";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

const TABS = ["vault", "providers"] as const;
type Tab = (typeof TABS)[number];

export const Route = createFileRoute("/dashboard/settings/vault")({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	loader: async ({ context }) => {
		await context.trpc.vault.status.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Secrets"),
	component: Page,
});

function Page() {
	const { tab: requested } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { data: permissions } = api.user.getPermissions.useQuery();
	// The merged page replaced two nav entries that carried their own gates.
	const canSeeProviders = !!permissions?.vaultProvider.read;
	const wanted: Tab = TABS.includes(requested as Tab)
		? (requested as Tab)
		: "vault";
	const tab: Tab =
		wanted === "providers" && !canSeeProviders ? "vault" : wanted;

	return (
		<PageContainer>
			<PageHeader
				title="Secrets"
				description="Values your services read by reference, so they are never written into a config in plain text."
			/>
			<Tabs
				value={tab}
				onValueChange={(next) => {
					// Keeps the tab shareable and survives a reload.
					navigate({ search: { tab: next }, replace: true });
				}}
			>
				<TabsList>
					<TabsTrigger value="vault">Dokploy vault</TabsTrigger>
					{canSeeProviders && (
						<TabsTrigger value="providers">External providers</TabsTrigger>
					)}
				</TabsList>
				<TabsContent value="vault" className="mt-4">
					<VaultSettings embedded />
				</TabsContent>
				{canSeeProviders && (
					<TabsContent value="providers" className="mt-4">
						<ShowVaultProviders embedded />
					</TabsContent>
				)}
			</Tabs>
		</PageContainer>
	);
}
