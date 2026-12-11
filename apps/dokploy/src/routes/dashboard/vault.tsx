import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { OrganizationVariables } from "~/components/abhash/vault/organization-variables";
import {
	CreateSecret,
	VaultSecrets,
	VaultSettingsTab,
} from "~/components/abhash/vault/vault-settings";
import { ShowVaultProviders } from "~/components/dashboard/settings/vault/show-vault-providers";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

const TABS = ["secrets", "variables", "providers", "settings"] as const;
type Tab = (typeof TABS)[number];

export const Route = createFileRoute("/dashboard/vault")({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	loader: async ({ context }) => {
		await context.trpc.vault.status.prefetch();
	},
	head: ({ matches }) => pageTitle(matches, "Vault"),
	component: Page,
});

function Page() {
	const { tab: requested } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { data: me } = api.user.get.useQuery();
	const { data: status } = api.vault.status.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canSeeProviders = !!permissions?.vaultProvider.read;
	const isAdmin = me?.role === "owner" || me?.role === "admin";
	const wanted: Tab = TABS.includes(requested as Tab)
		? (requested as Tab)
		: "secrets";
	const tab: Tab =
		wanted === "providers" && !canSeeProviders ? "secrets" : wanted;
	// While the vault is off the page is just the turn-on card; the other
	// tabs stay reachable by URL because variables and providers work without it.
	const offCard = status && !status.enabled && tab === "secrets";

	return (
		<PageContainer>
			<PageHeader
				title="Vault"
				description="Secrets and shared variables your services read by reference, so no value sits in a config in plain text."
				actions={
					status?.enabled && tab === "secrets" ? (
						<CreateSecret canUseOrganization={isAdmin} />
					) : undefined
				}
			/>
			{offCard ? (
				<VaultSecrets />
			) : (
				<Tabs
					value={tab}
					onValueChange={(next) =>
						navigate({ search: { tab: next }, replace: true })
					}
				>
					<TabsList>
						<TabsTrigger value="secrets">Secrets</TabsTrigger>
						<TabsTrigger value="variables">Variables</TabsTrigger>
						{canSeeProviders && (
							<TabsTrigger value="providers">Providers</TabsTrigger>
						)}
						<TabsTrigger value="settings">Settings</TabsTrigger>
					</TabsList>
					<TabsContent value="secrets" className="mt-4">
						<VaultSecrets />
					</TabsContent>
					<TabsContent value="variables" className="mt-4">
						<OrganizationVariables />
					</TabsContent>
					{canSeeProviders && (
						<TabsContent value="providers" className="mt-4">
							<ShowVaultProviders embedded />
						</TabsContent>
					)}
					<TabsContent value="settings" className="mt-4">
						<VaultSettingsTab />
					</TabsContent>
				</Tabs>
			)}
		</PageContainer>
	);
}
