import { Link } from "@tanstack/react-router";
import { EyeIcon, Globe, Loader2, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { dnsProviderIcons } from "~/components/icons/dns-provider-icons";
import { DialogAction } from "~/components/shared/dialog-action";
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
					<div className="flex flex-1 flex-row items-center justify-center gap-2 text-sm text-muted-foreground">
						<span>Loading...</span>
						<Loader2 className="animate-spin size-4" />
					</div>
				) : data?.length === 0 ? (
					<div className="flex min-h-[50vh] flex-col items-center justify-center gap-3">
						<Globe className="size-8 text-muted-foreground" />
						<span className="font-medium text-muted-foreground">
							No DNS providers connected
						</span>
						<span className="max-w-sm text-center text-sm text-muted-foreground">
							Add Cloudflare or Route53 credentials to manage domain records
							without leaving Dokploy.
						</span>
					</div>
				) : (
					<ul className="flex flex-col gap-2">
						{data?.map((provider) => {
							const ProviderIcon = dnsProviderIcons[provider.providerType];
							return (
								<li
									key={provider.dnsProviderId}
									className="group relative flex items-center gap-3 rounded-lg px-4 py-3 transition-colors duration-150 ease-out hover:border-foreground/20 hover:bg-muted/50 focus-within:border-ring bg-muted/40"
								>
									<Link
										to="/dashboard/settings/dns/$dnsProviderId"
										params={{ dnsProviderId: provider.dnsProviderId }}
										aria-label={`View domains for ${provider.name}`}
										className="absolute inset-0 rounded-lg outline-none"
									/>
									<ProviderIcon className="size-7 shrink-0" />
									<div className="flex min-w-0 flex-col gap-0.5">
										<span className="truncate text-sm font-medium">
											{provider.name}
										</span>
										<span className="text-xs text-muted-foreground">
											{providerLabels[provider.providerType] ??
												provider.providerType}
										</span>
									</div>

									<div className="relative z-10 ml-auto flex flex-row items-center gap-1">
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
													title="Delete DNS Provider"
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
															variant="ghost"
															size="icon"
															className="text-muted-foreground hover:bg-red-500/10 hover:text-red-500"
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
