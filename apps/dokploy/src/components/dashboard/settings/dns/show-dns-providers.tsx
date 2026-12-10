import { Link } from "@tanstack/react-router";
import { EyeIcon, Globe, Loader2, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { dnsProviderIcons } from "~/components/icons/dns-provider-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { api } from "~/utils/api";
import { HandleDnsProvider } from "./handle-dns-provider";

const providerLabels: Record<string, string> = {
	cloudflare: "Cloudflare",
	route53: "AWS Route53",
	porkbun: "Porkbun",
	infomaniak: "Infomaniak",
	ovh: "OVHcloud",
};

export const ShowDnsProviders = () => {
	const [removingId, setRemovingId] = useState<string | null>(null);
	const { mutateAsync } = api.dnsProvider.remove.useMutation();
	const { data, isPending, refetch } = api.dnsProvider.all.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();

	return (
		<PageContainer>
			<PageHeader
				title="DNS providers"
				description="Connect a DNS provider so Dokploy can create the A or CNAME record for a domain instead of you setting it up by hand."
				actions={permissions?.dnsProvider.create && <HandleDnsProvider />}
			/>
			<div className="flex flex-col gap-4">
				{isPending ? (
					<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
						Loading…
					</div>
				) : data?.length === 0 ? (
					<EmptyState
						icon={Globe}
						title="No DNS providers yet"
						description="Add Cloudflare or Route53 credentials to manage domain records without leaving Dokploy."
					/>
				) : (
					<ul className="flex flex-col divide-y divide-border/70 border-y border-border/70">
						{data?.map((provider) => {
							const ProviderIcon = dnsProviderIcons[provider.providerType];
							return (
								<li
									key={provider.dnsProviderId}
									className="group relative flex min-h-14 items-center gap-3 py-2"
								>
									<Link
										to="/dashboard/settings/dns/$dnsProviderId"
										params={{ dnsProviderId: provider.dnsProviderId }}
										aria-label={`View domains for ${provider.name}`}
										className="absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
									/>
									<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
										<ProviderIcon className="size-4" />
									</div>
									<div className="flex min-w-0 flex-col gap-0.5">
										<span className="truncate text-sm font-medium group-hover:underline group-hover:underline-offset-4">
											{provider.name}
										</span>
										<span className="text-[13px] text-muted-foreground">
											{providerLabels[provider.providerType] ??
												provider.providerType}
										</span>
									</div>

									<div className="relative z-10 ml-auto flex shrink-0 items-center gap-1">
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													variant="ghost"
													size="icon"
													className="text-muted-foreground"
													asChild
												>
													<Link
														to="/dashboard/settings/dns/$dnsProviderId"
														params={{
															dnsProviderId: provider.dnsProviderId,
														}}
													>
														<EyeIcon className="size-4" />
														<span className="sr-only">View domains</span>
													</Link>
												</Button>
											</TooltipTrigger>
											<TooltipContent>View domains</TooltipContent>
										</Tooltip>

										{permissions?.dnsProvider.update && (
											<HandleDnsProvider
												dnsProviderId={provider.dnsProviderId}
											/>
										)}
										{permissions?.dnsProvider.delete && (
											<Tooltip>
												<DialogAction
													title="Delete DNS provider"
													description="Domains that rely on this provider to manage their records will need to be updated manually. Are you sure?"
													type="destructive"
													onClick={async () => {
														setRemovingId(provider.dnsProviderId);
														await mutateAsync({
															dnsProviderId: provider.dnsProviderId,
														})
															.then(() => {
																toast.success("DNS provider deleted");
																refetch();
															})
															.catch(() => {
																toast.error("Error deleting the DNS provider");
															})
															.finally(() => setRemovingId(null));
													}}
												>
													<TooltipTrigger asChild>
														<Button
															aria-label="Delete"
															variant="ghost"
															size="icon"
															className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
															isLoading={removingId === provider.dnsProviderId}
														>
															<Trash2 className="size-4" />
															<span className="sr-only">Delete provider</span>
														</Button>
													</TooltipTrigger>
												</DialogAction>
												<TooltipContent>Delete provider</TooltipContent>
											</Tooltip>
										)}
									</div>
								</li>
							);
						})}
					</ul>
				)}
			</div>
		</PageContainer>
	);
};
