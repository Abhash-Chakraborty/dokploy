import { Trash2, Vault } from "lucide-react";
import { toast } from "sonner";
import {
	ProviderCopyBadge,
	ProviderCopyButton,
} from "~/components/abhash/vault/provider-copy";
import { vaultProviderIcons } from "~/components/icons/vault-provider-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState, SectionHeader } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { HandleVaultProvider } from "./handle-vault-provider";

const providerLabels: Record<string, string> = {
	hashicorp: "HashiCorp Vault",
	infisical: "Infisical",
	aws: "AWS Secrets Manager",
	"aws-parameter-store": "AWS Parameter Store",
	doppler: "Doppler",
	azure: "Azure Key Vault",
	scaleway: "Scaleway Secret Manager",
	phase: "Phase",
	onepassword: "1Password",
	bitwarden: "Bitwarden Secrets Manager",
	vaultwarden: "Vaultwarden",
};

export const ShowVaultProviders = ({
	embedded = false,
}: {
	embedded?: boolean;
}) => {
	const { mutateAsync, isPending: isRemoving } =
		api.vaultProvider.remove.useMutation();
	const { data, isPending, refetch } = api.vaultProvider.all.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const { data: me } = api.user.get.useQuery();
	const isAdmin = me?.role === "owner" || me?.role === "admin";
	const copies = api.secretMirror.list.useQuery(undefined, {
		enabled: isAdmin,
	});
	const copyFor = (id: string) =>
		copies.data?.find((copy) => copy.vaultProviderId === id);

	return (
		<div className="flex w-full flex-col gap-4">
			<SectionHeader
				title={embedded ? undefined : "Secrets providers"}
				description={
					<>
						Connect external secret managers and reference their secrets in
						environment variables with{" "}
						<code className="font-mono">{"${{vault.<name>.<secret>}}"}</code>
					</>
				}
				actions={
					permissions?.vaultProvider.create ? (
						<HandleVaultProvider />
					) : undefined
				}
			/>
			{isPending ? (
				<ListSkeleton rowHeight={56} />
			) : data?.length === 0 ? (
				<EmptyState
					icon={Vault}
					title="No secrets providers yet"
					description="Connect 1Password, Bitwarden, HashiCorp Vault, Infisical, AWS, Doppler, Azure and others to read secrets at deploy time."
				/>
			) : (
				<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
					{data?.map((provider) => {
						const ProviderIcon = vaultProviderIcons[provider.providerType];
						return (
							<div
								key={provider.vaultProviderId}
								className="flex min-h-14 items-center justify-between gap-4 py-2"
							>
								<div className="flex min-w-0 items-center gap-3">
									<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
										<ProviderIcon className="size-4" />
									</div>
									<div className="flex min-w-0 flex-col gap-0.5">
										<span className="flex flex-wrap items-center gap-2 text-sm font-medium">
											{provider.name}
											{provider.assignments.length === 0 ? (
												<Badge variant="destructive">Not assigned</Badge>
											) : (
												<Badge variant="secondary">
													{provider.assignments.length}{" "}
													{provider.assignments.length === 1
														? "project"
														: "projects"}
												</Badge>
											)}
											<ProviderCopyBadge
												copy={copyFor(provider.vaultProviderId)}
											/>
										</span>
										<span className="truncate text-[13px] text-muted-foreground">
											{providerLabels[provider.providerType] ??
												provider.providerType}
											{" · "}
											<code className="font-mono">
												{`\${{vault.${provider.name}.…}}`}
											</code>
										</span>
									</div>
								</div>

								<div className="flex shrink-0 items-center gap-1">
									{isAdmin && provider.providerType === "onepassword" && (
										<ProviderCopyButton
											vaultProviderId={provider.vaultProviderId}
											providerName={provider.name}
											onChange={() => copies.refetch()}
										/>
									)}
									{permissions?.vaultProvider.update && (
										<HandleVaultProvider
											vaultProviderId={provider.vaultProviderId}
										/>
									)}
									{permissions?.vaultProvider.delete && (
										<DialogAction
											title="Delete secrets provider"
											description="Deployments referencing this provider will fail. Are you sure?"
											type="destructive"
											onClick={async () => {
												await mutateAsync({
													vaultProviderId: provider.vaultProviderId,
												})
													.then(() => {
														toast.success("Secrets provider deleted");
														refetch();
													})
													.catch(() => {
														toast.error("Error deleting the secrets provider");
													});
											}}
										>
											<Button
												aria-label="Delete"
												variant="ghost"
												size="icon"
												className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
												isLoading={isRemoving}
											>
												<Trash2 className="size-4" />
											</Button>
										</DialogAction>
									)}
								</div>
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
};
