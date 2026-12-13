import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Network, RefreshCw, Settings2 } from "lucide-react";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { Bento, EmptyState, StatTile } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { GroupsTile, RulesTile } from "./network-access";
import { AdvisoriesTile } from "./network-advisories";
import { DevicesTab } from "./network-devices";
import { DnsTiles, KeysTile, PosturesTile, RoutesTile } from "./network-extras";
import { HistoryTab, PolicyTab } from "./network-policy";
import { PublishedTile } from "./network-published";
import {
	ago,
	fail,
	KIND_NAME,
	NetworkScope,
	type Overview,
	SOURCE_LABEL,
	useNetworkScope,
} from "./network-shared";

export const NETWORK_TABS = [
	"devices",
	"rules",
	"routes",
	"published",
	"dns",
	"keys",
	"checks",
	"policy",
	"history",
] as const;

export type NetworkTab = (typeof NETWORK_TABS)[number];

const Stats = ({ overview }: { overview: Overview }) => {
	const devices = api.secureNetwork.devices.useQuery(useNetworkScope());
	const rules = api.secureNetwork.rules.useQuery(useNetworkScope());
	const items = devices.data?.items ?? [];
	const online = items.filter((device) => device.connected).length;
	const waiting = items.filter((device) => device.pending).length;
	const value = (pending: boolean, node: React.ReactNode) =>
		pending ? <Skeleton className="my-1.5 h-5 w-16" /> : node;
	return (
		<>
			<StatTile
				label="Devices online"
				value={value(devices.isPending, `${online} of ${items.length}`)}
				hint={
					overview.provider.lastSyncAt
						? `Synced ${ago(overview.provider.lastSyncAt)}`
						: "Syncs every 5 minutes"
				}
			/>
			<StatTile
				label="Waiting for approval"
				value={value(
					devices.isPending,
					<span className={cn(waiting > 0 && "text-amber-500")}>
						{waiting}
					</span>,
				)}
				hint={waiting ? "Approve them under Devices" : "Nobody is waiting"}
			/>
			<StatTile
				label="Access rules"
				value={value(rules.isPending, rules.data?.items.length ?? 0)}
				hint={`${rules.data?.items.filter((rule) => rule.managed).length ?? 0} of them Dokploy's`}
			/>
			<StatTile
				label="Last change"
				value={overview.lastChange ? ago(overview.lastChange.at) : "None yet"}
				hint={
					overview.lastChange
						? `From ${SOURCE_LABEL[overview.lastChange.source]?.toLowerCase() ?? overview.lastChange.source}`
						: "Recorded on every apply"
				}
			/>
		</>
	);
};

export const NetworkPage = () => {
	const utils = api.useUtils();
	const search = useSearch({ strict: false }) as {
		tab?: string;
		network?: string;
	};
	const navigate = useNavigate();
	const tab: NetworkTab = NETWORK_TABS.includes(search.tab as NetworkTab)
		? (search.tab as NetworkTab)
		: "devices";
	// Unset is the preferred network, as the page always showed.
	const networkId = search.network || undefined;
	const go = (next: { tab?: string; network?: string }) =>
		navigate({
			to: "/dashboard/network",
			search: {
				...(next.tab && next.tab !== "devices" ? { tab: next.tab } : {}),
				...(next.network ? { network: next.network } : {}),
			},
			replace: true,
		});
	const setTab = (value: string) => go({ tab: value, network: networkId });
	const {
		data: overview,
		isPending,
		error,
	} = api.secureNetwork.overview.useQuery(
		networkId ? { providerId: networkId } : undefined,
	);
	const sync = api.mesh.sync.useMutation({
		onSuccess: async (result) => {
			toast.success(
				`${result.peers} devices read, ${result.matched} matched to servers`,
			);
			await utils.secureNetwork.invalidate();
		},
		onError: fail,
	});
	const [focusLines, setFocusLines] = useState<{
		from: number;
		to: number;
	} | null>(null);
	const [restore, setRestore] = useState<{
		content: string;
		label: string;
	} | null>(null);
	const clearRestore = useCallback(() => setRestore(null), []);

	const header = (
		<PageHeader
			title="Network"
			description={
				overview
					? `Devices, access rules, routes, DNS and the policy file of ${overview.provider.name}, kept in step with ${KIND_NAME[overview.provider.kind]}.`
					: "Devices, access rules, routes, DNS and the policy file of your secure network."
			}
			actions={
				<>
					{overview && overview.networks.length > 1 && (
						<Select
							value={overview.provider.id}
							onValueChange={(id) => {
								const picked = overview.networks.find(
									(entry) => entry.id === id,
								);
								go({
									// Published services are NetBird's alone.
									tab:
										tab === "published" && picked?.kind !== "netbird"
											? "devices"
											: tab,
									network: picked?.preferred ? undefined : id,
								});
							}}
						>
							<SelectTrigger size="sm" aria-label="Network" className="w-44">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{overview.networks.map((entry) => (
									<SelectItem key={entry.id} value={entry.id}>
										{entry.name}
										{entry.preferred ? " (preferred)" : ""}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					)}
					{overview && (
						<Button
							variant="ghost"
							size="sm"
							isLoading={sync.isPending}
							onClick={() =>
								sync.mutate(networkId ? { providerId: networkId } : undefined)
							}
						>
							<RefreshCw className="size-4" />
							Sync now
						</Button>
					)}
					<Button variant="ghost" size="sm" asChild>
						<Link to="/dashboard/settings/secure-network">
							<Settings2 className="size-4" />
							Provider settings
						</Link>
					</Button>
				</>
			}
		/>
	);

	if (isPending) {
		return (
			<PageContainer>
				{header}
				<Bento>
					{[0, 1, 2, 3].map((index) => (
						<TileSkeleton key={index} span={3} lines={1} />
					))}
					<TileSkeleton span={12} lines={8} />
				</Bento>
			</PageContainer>
		);
	}

	if (!overview) {
		return (
			<PageContainer>
				{header}
				{error ? (
					<div className="flex flex-col items-start gap-3">
						<AlertBlock type="error">{error.message}</AlertBlock>
						{networkId && (
							<Button size="sm" variant="outline" onClick={() => go({ tab })}>
								Show the preferred network
							</Button>
						)}
					</div>
				) : (
					<EmptyState
						icon={Network}
						title="No network is active"
						description="Add NetBird, Tailscale or Headscale and make it active. This page then shows its devices, rules and policy file."
						hints={[
							"Open Provider settings and add one",
							"Point its token at a vault secret",
							"Press Use this one",
						]}
						action={
							<Button size="sm" asChild>
								<Link to="/dashboard/settings/secure-network">
									Open provider settings
								</Link>
							</Button>
						}
					/>
				)}
			</PageContainer>
		);
	}

	const caps = overview.capabilities;
	const controlPeer = overview.provider.controlPeerId;

	return (
		<NetworkScope.Provider value={networkId}>
			<PageContainer>
				{header}
				<Bento>
					<Stats overview={overview} />
					{overview.error && (
						<div className="col-span-full">
							<AlertBlock type="error">{overview.error}</AlertBlock>
						</div>
					)}
					{overview.provider.lastSyncError && (
						<div className="col-span-full">
							<AlertBlock type="warning">
								The last sync failed: {overview.provider.lastSyncError}
							</AlertBlock>
						</div>
					)}
					{!controlPeer && (
						<div className="col-span-full">
							<AlertBlock type="info">
								Mark the machine Dokploy runs on under Devices (its menu, This
								is Dokploy's machine). It then joins {overview.provider.prefix}
								-control so the rules that let Dokploy reach your servers match
								it.
							</AlertBlock>
						</div>
					)}
					<AdvisoriesTile
						onOpen={(next) => {
							setTab(next);
							document
								.getElementById("network-tabs")
								?.scrollIntoView({ behavior: "smooth", block: "start" });
						}}
					/>
				</Bento>

				<Tabs
					id="network-tabs"
					value={tab}
					onValueChange={setTab}
					className="mt-4 w-full"
				>
					<TabsList variant="line">
						<TabsTrigger value="devices">Devices</TabsTrigger>
						<TabsTrigger value="rules">Access rules</TabsTrigger>
						<TabsTrigger value="routes">Routes</TabsTrigger>
						{overview.provider.kind === "netbird" && (
							<TabsTrigger value="published">Published</TabsTrigger>
						)}
						<TabsTrigger value="dns">DNS</TabsTrigger>
						<TabsTrigger value="keys">Join keys</TabsTrigger>
						<TabsTrigger value="checks">Device checks</TabsTrigger>
						{caps.policy && (
							<TabsTrigger value="policy">Policy file</TabsTrigger>
						)}
						{caps.policy && <TabsTrigger value="history">History</TabsTrigger>}
					</TabsList>
					<TabsContent value="devices">
						<Bento>
							<DevicesTab overview={overview} />
						</Bento>
					</TabsContent>
					<TabsContent value="rules">
						<Bento>
							<RulesTile
								overview={overview}
								onOpenLines={(lines) => {
									setFocusLines(lines);
									setTab("policy");
								}}
							/>
							<GroupsTile overview={overview} />
						</Bento>
					</TabsContent>
					<TabsContent value="routes">
						<Bento>
							<RoutesTile overview={overview} />
						</Bento>
					</TabsContent>
					{overview.provider.kind === "netbird" && (
						<TabsContent value="published">
							<Bento>
								<PublishedTile overview={overview} />
							</Bento>
						</TabsContent>
					)}
					<TabsContent value="dns">
						<Bento>
							<DnsTiles overview={overview} />
						</Bento>
					</TabsContent>
					<TabsContent value="keys">
						<Bento>
							<KeysTile overview={overview} />
						</Bento>
					</TabsContent>
					<TabsContent value="checks">
						<Bento>
							<PosturesTile overview={overview} />
						</Bento>
					</TabsContent>
					{caps.policy && (
						<TabsContent value="policy">
							<Bento>
								<PolicyTab
									overview={overview}
									focusLines={focusLines}
									restore={restore}
									onRestored={clearRestore}
								/>
							</Bento>
						</TabsContent>
					)}
					{caps.policy && (
						<TabsContent value="history">
							<Bento>
								<HistoryTab
									onRestore={(version) => {
										setRestore(version);
										setTab("policy");
									}}
								/>
							</Bento>
						</TabsContent>
					)}
				</Tabs>
			</PageContainer>
		</NetworkScope.Provider>
	);
};
