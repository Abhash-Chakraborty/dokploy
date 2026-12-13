import { Link } from "@tanstack/react-router";
import { ChevronDown, EyeIcon, Globe, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConnectCloudflare } from "~/components/abhash/dns/connect-cloudflare";
import {
	CloudflareIcon,
	dnsProviderIcons,
} from "~/components/icons/dns-provider-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	EmptyState,
	Section,
	StatTile,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ListSkeleton, TileSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "~/components/ui/collapsible";
import { Skeleton } from "~/components/ui/skeleton";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { api, type RouterOutputs } from "~/utils/api";
import { HandleDnsProvider } from "./handle-dns-provider";

const providerLabels: Record<string, string> = {
	cloudflare: "Cloudflare",
	route53: "AWS Route53",
	porkbun: "Porkbun",
	infomaniak: "Infomaniak",
	ovh: "OVHcloud",
};

const STAT_SPAN = "@3xl/bento:col-span-2 @5xl/bento:col-span-4";

type Provider = RouterOutputs["dnsProvider"]["all"][number];

const ZoneCount = ({ dnsProviderId }: { dnsProviderId: string }) => {
	const { data, isPending, isError } = api.dnsProvider.listZones.useQuery(
		{ dnsProviderId },
		{ staleTime: 300_000, retry: false },
	);
	if (isPending) return <Skeleton className="h-3 w-14" />;
	if (isError) return <span className="text-destructive">Token rejected</span>;
	return (
		<span className="tabular-nums">
			{data.length} {data.length === 1 ? "zone" : "zones"}
		</span>
	);
};

const ProviderRows = ({
	providers,
	canUpdate,
	canDelete,
	onRemoved,
}: {
	providers: Provider[];
	canUpdate: boolean;
	canDelete: boolean;
	onRemoved: () => void;
}) => {
	const [removingId, setRemovingId] = useState<string | null>(null);
	const { mutateAsync } = api.dnsProvider.remove.useMutation();

	return (
		<ul className="flex flex-col divide-y divide-border/70 border-y border-border/70">
			{providers.map((provider) => {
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
						<div
							className={
								provider.providerType === "cloudflare"
									? "flex size-8 shrink-0 items-center justify-center rounded-md bg-orange-500/10 text-orange-500"
									: "flex size-8 shrink-0 items-center justify-center rounded-md bg-muted"
							}
						>
							<ProviderIcon className="size-4" />
						</div>
						<div className="flex min-w-0 flex-col gap-0.5">
							<span className="truncate text-sm font-medium group-hover:underline group-hover:underline-offset-4">
								{provider.name}
							</span>
							<span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
								{providerLabels[provider.providerType] ?? provider.providerType}
								{provider.providerType === "cloudflare" && (
									<>
										<span aria-hidden>·</span>
										<ZoneCount dnsProviderId={provider.dnsProviderId} />
									</>
								)}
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

							{canUpdate && (
								<HandleDnsProvider dnsProviderId={provider.dnsProviderId} />
							)}
							{canDelete && (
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
													onRemoved();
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
	);
};

export const ShowDnsProviders = () => {
	const { data, isPending, refetch } = api.dnsProvider.all.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const [connecting, setConnecting] = useState(false);
	const cloudflare = (data ?? []).filter(
		(provider) => provider.providerType === "cloudflare",
	);
	const others = (data ?? []).filter(
		(provider) => provider.providerType !== "cloudflare",
	);
	const [othersOpen, setOthersOpen] = useState<boolean | null>(null);
	const canCreate = permissions?.dnsProvider.create ?? false;
	const canUpdate = permissions?.dnsProvider.update ?? false;
	const canDelete = permissions?.dnsProvider.delete ?? false;
	const zoneCounts = api.useQueries((t) =>
		cloudflare.map((provider) =>
			t.dnsProvider.listZones(
				{ dnsProviderId: provider.dnsProviderId },
				{ staleTime: 300_000, retry: false },
			),
		),
	);
	const zoneTotal = zoneCounts.every((query) => query.isSuccess)
		? zoneCounts.reduce((sum, query) => sum + (query.data?.length ?? 0), 0)
		: null;
	const showConnect = canCreate && (cloudflare.length === 0 || connecting);

	return (
		<PageContainer>
			<PageHeader
				title="DNS"
				description="Connect Cloudflare once and new domains get their DNS record in one click, pointing at the server that serves them."
			/>
			<div className="flex flex-col gap-6">
				{isPending ? (
					<>
						<Bento>
							{[0, 1, 2].map((tile) => (
								<TileSkeleton
									key={tile}
									span={4}
									lines={1}
									className={STAT_SPAN}
								/>
							))}
							<TileSkeleton span={12} lines={4} />
						</Bento>
						<ListSkeleton rowHeight={56} />
					</>
				) : (
					<>
						<Bento>
							<StatTile
								className={STAT_SPAN}
								label="Cloudflare accounts"
								value={cloudflare.length}
								hint={
									cloudflare.length === 0 ? "Not connected yet" : "Connected"
								}
							/>
							<StatTile
								className={STAT_SPAN}
								label="Zones"
								value={
									cloudflare.length === 0 ? (
										0
									) : zoneTotal === null ? (
										<Skeleton className="mt-1 h-6 w-10" />
									) : (
										zoneTotal
									)
								}
								hint="Domains in these get records automatically"
							/>
							<StatTile
								className={STAT_SPAN}
								label="Other providers"
								value={others.length}
								hint="Route53, Porkbun, Infomaniak, OVHcloud"
							/>
							<Tile
								span={12}
								title={
									<span className="flex items-center gap-2">
										<span className="grid size-7 place-items-center rounded-md bg-orange-500/10">
											<CloudflareIcon className="size-4 text-orange-500" />
										</span>
										Cloudflare
									</span>
								}
								description={
									cloudflare.length === 0
										? "Most domains live here. Connect with a token that can read zones and edit DNS."
										: "Type a domain anywhere in Dokploy and, if it falls in one of these zones, Dokploy offers to create its record."
								}
								actions={
									canCreate &&
									cloudflare.length > 0 && (
										<Button
											variant={connecting ? "ghost" : "outline"}
											onClick={() => setConnecting((open) => !open)}
										>
											{connecting ? (
												"Cancel"
											) : (
												<>
													<Plus className="size-4" />
													Connect another account
												</>
											)}
										</Button>
									)
								}
							>
								{cloudflare.length > 0 && (
									<ProviderRows
										providers={cloudflare}
										canUpdate={canUpdate}
										canDelete={canDelete}
										onRemoved={refetch}
									/>
								)}
								{showConnect ? (
									<div
										className={
											cloudflare.length > 0
												? "t-tab-enter rounded-lg border border-border/70 bg-muted/20 p-4"
												: "t-tab-enter"
										}
									>
										<ConnectCloudflare onDone={() => setConnecting(false)} />
									</div>
								) : (
									cloudflare.length === 0 && (
										<EmptyState
											icon={Globe}
											title="Cloudflare isn't connected"
											description="Ask an owner or admin to connect it. Until then, domain forms show the record to add by hand."
										/>
									)
								)}
							</Tile>
						</Bento>

						<Collapsible
							open={othersOpen ?? others.length > 0}
							onOpenChange={setOthersOpen}
						>
							<Section>
								<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
									<CollapsibleTrigger className="group flex min-w-0 items-start gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
										<ChevronDown className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=closed]:-rotate-90" />
										<span className="flex min-w-0 flex-col gap-0.5">
											<span className="text-base leading-6 font-semibold tracking-tight">
												Other providers
											</span>
											<span className="text-[13px] leading-5 text-muted-foreground">
												AWS Route53, Porkbun, Infomaniak and OVHcloud work the
												same way once added.
											</span>
										</span>
									</CollapsibleTrigger>
									{canCreate && <HandleDnsProvider />}
								</div>
								<CollapsibleContent className="t-tab-enter">
									{others.length === 0 ? (
										<EmptyState
											icon={Globe}
											title="No other providers"
											description="Add one if some of your domains are hosted outside Cloudflare."
										/>
									) : (
										<ProviderRows
											providers={others}
											canUpdate={canUpdate}
											canDelete={canDelete}
											onRemoved={refetch}
										/>
									)}
								</CollapsibleContent>
							</Section>
						</Collapsible>
					</>
				)}
			</div>
		</PageContainer>
	);
};
