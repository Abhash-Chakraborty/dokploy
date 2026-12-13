import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import { Network, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	type ConnectPath,
	FailoverBadge,
	FailoverNotice,
} from "~/components/abhash/mesh/failover-notice";
import { MeshIcon } from "~/components/icons/abhash/mesh-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	EmptyState,
	KeyValue,
	KeyValueList,
	SettingRow,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { api, type RouterOutputs } from "~/utils/api";

type Provider = RouterOutputs["mesh"]["list"]["providers"][number];
type Kind = Provider["kind"];

const fail = (error: Error) => toast.error(error.message);

const KIND_LABEL: Record<Kind, string> = {
	netbird: "NetBird (self-hosted)",
	tailscale: "Tailscale",
	headscale: "Tailscale client with Headscale",
};

const KIND_DEFAULTS: Record<Kind, { name: string; tokenRef: string }> = {
	netbird: { name: "NetBird", tokenRef: "${{secret.NETBIRD_TOKEN}}" },
	tailscale: { name: "Tailscale", tokenRef: "${{secret.TAILSCALE_API_KEY}}" },
	headscale: { name: "Headscale", tokenRef: "${{secret.HEADSCALE_TOKEN}}" },
};

const TAILSCALE_API_URL = "https://api.tailscale.com";

/** The interface each client uses unless told otherwise. */
const DEFAULT_INTERFACE: Record<Kind, string> = {
	netbird: "wt0",
	tailscale: "tailscale0",
	headscale: "tailscale0",
};

const EditProvider = ({
	provider,
	multi = false,
}: {
	provider?: Provider;
	/** The multi-network switch: only then do rules match the interface. */
	multi?: boolean;
}) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [kind, setKind] = useState<Kind>(provider?.kind ?? "netbird");
	const [name, setName] = useState(
		provider?.name ?? KIND_DEFAULTS.netbird.name,
	);
	const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
	const [tokenRef, setTokenRef] = useState(
		provider?.tokenRef ?? KIND_DEFAULTS.netbird.tokenRef,
	);
	const [groupPrefix, setGroupPrefix] = useState(
		provider?.settings.groupPrefix ?? "dokploy",
	);
	const [manageDns, setManageDns] = useState(
		provider?.settings.manageDns ?? false,
	);
	const [swarmOverMesh, setSwarmOverMesh] = useState(
		provider?.settings.swarmOverMesh ?? false,
	);
	const [sshPort, setSshPort] = useState(
		String(provider?.settings.sshPort ?? 22),
	);
	const [rosenpass, setRosenpass] = useState(
		provider?.settings.rosenpass ?? false,
	);
	const [networkRange, setNetworkRange] = useState(
		provider?.settings.networkRange ?? "",
	);
	const [interfaceName, setInterfaceName] = useState(
		provider?.settings.interfaceName ?? "",
	);
	const save = api.mesh.save.useMutation();

	const changeKind = (next: Kind) => {
		// Follow the provider with the suggested name and secret, unless the
		// person already typed their own.
		if (name === KIND_DEFAULTS[kind].name) setName(KIND_DEFAULTS[next].name);
		if (tokenRef === KIND_DEFAULTS[kind].tokenRef) {
			setTokenRef(KIND_DEFAULTS[next].tokenRef);
		}
		setKind(next);
	};

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				{provider ? (
					<Button variant="ghost" size="sm">
						Edit
					</Button>
				) : (
					<Button>
						<Plus className="size-4" />
						Add provider
					</Button>
				)}
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{provider ? `Edit ${provider.name}` : "Add a mesh provider"}
					</DialogTitle>
					<DialogDescription>
						Only objects named with the prefix below are managed.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					<div className="grid gap-3 sm:grid-cols-2">
						<div className="flex flex-col gap-1.5">
							<Label>Provider</Label>
							<Select
								value={kind}
								onValueChange={(value) => changeKind(value as Kind)}
								disabled={!!provider}
							>
								<SelectTrigger>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="netbird">{KIND_LABEL.netbird}</SelectItem>
									<SelectItem value="tailscale">
										{KIND_LABEL.tailscale}
									</SelectItem>
									<SelectItem value="headscale">
										{KIND_LABEL.headscale}
									</SelectItem>
								</SelectContent>
							</Select>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label>Name</Label>
							<Input
								value={name}
								onChange={(event) => setName(event.target.value)}
							/>
						</div>
					</div>
					{kind !== "tailscale" && (
						<div className="flex flex-col gap-1.5">
							<Label>
								{kind === "netbird" ? "Management URL" : "Headscale URL"}
							</Label>
							<Input
								value={baseUrl}
								placeholder={
									kind === "netbird"
										? "https://netbird.example.com"
										: "https://headscale.example.com"
								}
								onChange={(event) => setBaseUrl(event.target.value)}
							/>
						</div>
					)}
					<div className="flex flex-col gap-1.5">
						<Label>
							{kind === "tailscale"
								? "API access token (a vault secret)"
								: "API token (a vault secret)"}
						</Label>
						<Input
							value={tokenRef}
							onChange={(event) => setTokenRef(event.target.value)}
						/>
						<p className="text-xs text-muted-foreground">
							{kind === "tailscale"
								? "Generate one in the Tailscale admin console at Settings > Keys; only the secret's name is stored here."
								: "Only the name is stored here."}
						</p>
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<div className="flex flex-col gap-1.5">
							<Label>Name prefix</Label>
							<Input
								value={groupPrefix}
								onChange={(event) => setGroupPrefix(event.target.value)}
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label>SSH port</Label>
							<Input
								value={sshPort}
								inputMode="numeric"
								onChange={(event) => setSshPort(event.target.value)}
							/>
						</div>
					</div>
					{multi && (
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="mesh-interface">Network interface</Label>
							<Input
								id="mesh-interface"
								value={interfaceName}
								placeholder={DEFAULT_INTERFACE[kind]}
								onChange={(event) => setInterfaceName(event.target.value)}
							/>
							<p className="text-xs text-muted-foreground">
								Firewall rules for this network only match traffic on this
								interface. Leave empty for {DEFAULT_INTERFACE[kind]}
								{kind === "netbird"
									? ". A different name is passed to netbird up when a server joins."
									: ", the Tailscale client's own."}
							</p>
						</div>
					)}
					{kind === "headscale" && (
						<div className="flex flex-col gap-1.5">
							<Label>Address range</Label>
							<Input
								value={networkRange}
								placeholder="100.64.0.0/10"
								onChange={(event) => setNetworkRange(event.target.value)}
							/>
							<p className="text-xs text-muted-foreground">
								Headscale's prefixes setting. Leave empty for the default.
							</p>
						</div>
					)}
					<div className="flex flex-col">
						<SettingRow
							htmlFor="mesh-manage-dns"
							label="Let the mesh manage DNS"
							description="Off keeps your servers' container DNS untouched."
							control={
								<Switch
									id="mesh-manage-dns"
									checked={manageDns}
									onCheckedChange={setManageDns}
								/>
							}
						/>
						<SettingRow
							htmlFor="mesh-swarm"
							label="Swarm over the mesh"
							description="Opens the Swarm ports between servers."
							control={
								<Switch
									id="mesh-swarm"
									checked={swarmOverMesh}
									onCheckedChange={setSwarmOverMesh}
								/>
							}
						/>
						{kind === "netbird" && (
							<SettingRow
								htmlFor="mesh-rosenpass"
								label="Post-quantum keys (Rosenpass)"
								description="Servers join with Rosenpass on top of WireGuard. Peers without it still connect. Servers already joined change from the Security page."
								control={
									<Switch
										id="mesh-rosenpass"
										checked={rosenpass}
										onCheckedChange={setRosenpass}
									/>
								}
							/>
						)}
					</div>
				</div>
				<DialogFooter>
					<Button
						isLoading={save.isPending}
						onClick={async () => {
							await save
								.mutateAsync({
									id: provider?.id,
									kind,
									name,
									baseUrl: kind === "tailscale" ? TAILSCALE_API_URL : baseUrl,
									tokenRef,
									settings: {
										groupPrefix,
										manageDns,
										swarmOverMesh,
										rosenpass: kind === "netbird" && rosenpass,
										sshPort: Number(sshPort) || 22,
										networkRange:
											kind === "headscale" && networkRange.trim()
												? networkRange.trim()
												: undefined,
										// Empty resets it to the default; without the switch
										// the stored value is left alone.
										...(multi ? { interfaceName: interfaceName.trim() } : {}),
									},
								})
								.then(async () => {
									toast.success("Saved");
									await utils.mesh.list.invalidate();
									setOpen(false);
								})
								.catch(fail);
						}}
					>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

/**
 * A fleet joined to NetBird or Tailscale by hand leaves no trace in Dokploy,
 * so the provider list is empty and the page looks like nothing is set up.
 * This reads the client on each server instead of asking a provider API.
 */
const DetectedMesh = () => {
	const [open, setOpen] = useState(false);
	const { data, isFetching, refetch } = api.mesh.detect.useQuery(undefined, {
		enabled: open,
		refetchOnWindowFocus: false,
	});

	const found = data?.filter((row) => row.kind) ?? [];

	return (
		<>
			<Tile
				span={5}
				title="Already on a mesh?"
				description="Check what each server is running, without changing anything."
				actions={
					<Button
						variant="outline"
						size="sm"
						isLoading={isFetching}
						onClick={() => (open ? refetch() : setOpen(true))}
					>
						<Search className="size-4" />
						{open ? "Scan again" : "Scan servers"}
					</Button>
				}
			>
				<p className="text-[13px] text-muted-foreground">
					{open && !isFetching && data
						? found.length === 0
							? "No mesh client found on any server."
							: `Found a client on ${found.length} of ${data.length} servers. Add the matching provider to manage them here.`
						: "A server joined by hand leaves no trace in Dokploy. The scan asks the mesh client on each server."}
				</p>
			</Tile>
			{open && !isFetching && data && (
				<Tile span={12} title="Scan results">
					<Table>
						<TableHeader>
							<TableRow className="hover:bg-transparent">
								<TableHead className="pl-0">Server</TableHead>
								<TableHead>Client</TableHead>
								<TableHead>Address</TableHead>
								<TableHead>Version</TableHead>
								<TableHead className="w-full pr-0">Notes</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{data.map((row) => (
								<TableRow key={row.serverId}>
									<TableCell className="pl-0 font-medium">{row.name}</TableCell>
									<TableCell>
										{row.kind ? (
											<Badge variant="green">{KIND_LABEL[row.kind]}</Badge>
										) : row.error ? (
											<Badge variant="red">unreachable</Badge>
										) : (
											<Badge variant="outline">no client</Badge>
										)}
									</TableCell>
									<TableCell className="font-mono text-xs text-muted-foreground">
										{row.meshIp ?? row.ipAddress}
									</TableCell>
									<TableCell className="text-muted-foreground">
										{row.clientVersion ?? "—"}
									</TableCell>
									<TableCell className="max-w-0 pr-0">
										<div className="flex items-center gap-2">
											{row.tracked && (
												<Badge variant="secondary">tracked</Badge>
											)}
											{row.connectedOverMesh && (
												<Badge variant="blue">Dokploy connects over it</Badge>
											)}
											{row.error && (
												<span className="truncate text-[13px] text-destructive">
													{row.error}
												</span>
											)}
										</div>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</Tile>
			)}
		</>
	);
};

type ServerRow = RouterOutputs["mesh"]["list"]["servers"][number];

/**
 * Leaves one network. Dokploy first checks that this doesn't cut it off:
 * a refusal is shown as is, and leaving the network Dokploy connects over
 * right now needs a confirmation that says which path it moves to.
 */
const LeaveNetwork = ({
	serverId,
	network,
	onLeave,
}: {
	serverId: string;
	network: Provider;
	onLeave: (confirm: boolean) => Promise<void>;
}) => {
	const utils = api.useUtils();
	const [checking, setChecking] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const start = async () => {
		setChecking(true);
		try {
			const check = await utils.mesh.leaveCheck.fetch(
				{ serverId, providerId: network.id },
				{ staleTime: 0 },
			);
			if (!check.allowed) {
				toast.error(check.reason ?? "Leaving is refused");
			} else if (check.needsConfirm) {
				setNotice(check.reason);
			} else {
				await onLeave(false);
			}
		} catch (error) {
			fail(error as Error);
		} finally {
			setChecking(false);
		}
	};
	return (
		<>
			<Button variant="ghost" size="sm" isLoading={checking} onClick={start}>
				Leave
			</Button>
			<Dialog
				open={notice !== null}
				onOpenChange={(open) => {
					if (!open) setNotice(null);
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Leave {network.name}?</DialogTitle>
						<DialogDescription>{notice}</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" onClick={() => setNotice(null)}>
							Cancel
						</Button>
						<Button
							variant="destructive"
							onClick={async () => {
								setNotice(null);
								await onLeave(true);
							}}
						>
							Leave {network.name}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
};

/**
 * One row per server, with its address and status on every network. Join
 * and leave act on one network only; a network that is off is shown but
 * can't be joined or left until it is on again.
 */
const MultiNetworkServers = ({
	servers,
	networks,
	onJoin,
	onLeave,
}: {
	servers: ServerRow[];
	networks: Provider[];
	onJoin: (serverId: string, providerId: string) => Promise<void>;
	onLeave: (
		serverId: string,
		providerId: string,
		confirm: boolean,
	) => Promise<void>;
}) => (
	<Table>
		<TableHeader>
			<TableRow className="hover:bg-transparent">
				<TableHead className="pl-0">Server</TableHead>
				{networks.map((network) => (
					<TableHead key={network.id}>
						{network.name}
						{network.active
							? network.preferred
								? " (preferred)"
								: ""
							: " (off)"}
					</TableHead>
				))}
				<TableHead className="w-full pr-0">Dokploy connects over</TableHead>
			</TableRow>
		</TableHeader>
		<TableBody>
			{servers.map((row) => (
				<TableRow key={row.serverId}>
					<TableCell className="pl-0 font-medium">{row.name}</TableCell>
					{networks.map((network) => {
						const member = row.networks.find(
							(entry) => entry.providerId === network.id,
						);
						return (
							<TableCell key={network.id}>
								<div className="flex items-center gap-2">
									{member ? (
										<>
											<Badge
												variant={
													member.status === "connected" ? "green" : "yellow"
												}
											>
												{member.status}
											</Badge>
											<span className="font-mono text-xs text-muted-foreground">
												{member.meshIp ?? "—"}
											</span>
											{network.active && (
												<LeaveNetwork
													serverId={row.serverId}
													network={network}
													onLeave={(confirm) =>
														onLeave(row.serverId, network.id, confirm)
													}
												/>
											)}
										</>
									) : network.active ? (
										<Button
											variant="outline"
											size="sm"
											onClick={() => onJoin(row.serverId, network.id)}
										>
											Join
										</Button>
									) : (
										<span className="text-[13px] text-muted-foreground">—</span>
									)}
								</div>
							</TableCell>
						);
					})}
					<TableCell className="pr-0">
						{row.connectPath ? (
							<FailoverBadge
								name={row.name}
								path={row.connectPath as ConnectPath}
							/>
						) : (
							<span className="text-[13px] text-muted-foreground">
								{row.connectVia === "mesh"
									? (networks.find((network) => network.id === row.via)?.name ??
										"the mesh")
									: `its address ${row.ipAddress}`}
							</span>
						)}
					</TableCell>
				</TableRow>
			))}
		</TableBody>
	</Table>
);

export const MeshSettings = () => {
	const utils = api.useUtils();
	const { data } = api.mesh.list.useQuery();
	const setActive = api.mesh.setActive.useMutation();
	const test = api.mesh.test.useMutation();
	const plan = api.mesh.plan.useMutation();
	const sync = api.mesh.sync.useMutation();
	const join = api.mesh.join.useMutation();
	const leave = api.mesh.leave.useMutation();
	const remove = api.mesh.remove.useMutation();
	const saveSettings = api.mesh.saveSettings.useMutation();
	const setNetworkActive = api.mesh.setNetworkActive.useMutation();
	const setPreferred = api.mesh.setPreferred.useMutation();
	const [preview, setPreview] = useState<string | null>(null);

	const syncOne = api.mesh.sync.useMutation();
	const multi = data?.settings.multiNetwork ?? false;
	const actives = data?.providers.filter((provider) => provider.active) ?? [];
	// Every network for the server table: active ones first, preferred first.
	const everyNetwork = [...(data?.providers ?? [])].sort(
		(a, b) =>
			Number(b.active) - Number(a.active) ||
			Number(b.preferred) - Number(a.preferred) ||
			a.name.localeCompare(b.name),
	);
	const active = actives.find((provider) => provider.preferred) ?? actives[0];
	const joined = data?.servers.filter((row) => row.mesh) ?? [];
	const refresh = () => utils.mesh.list.invalidate();
	const changeSettings = async (change: {
		multiNetwork?: boolean;
		publicFallback?: boolean;
	}) => {
		await saveSettings
			.mutateAsync(change)
			.then(async () => {
				toast.success("Saved");
				await refresh();
			})
			.catch(fail);
	};
	const connected = joined.filter(
		(row) => row.mesh?.status === "connected",
	).length;

	return (
		<PageContainer>
			<PageHeader
				title="Secure network"
				description={
					multi
						? "Private networks for your servers. Dokploy connects over the preferred one."
						: "One private network for your servers. One provider at a time."
				}
				actions={
					<>
						<Button variant="ghost" size="sm" asChild>
							<Link to="/dashboard/network">
								<Network className="size-4" />
								Devices, rules and policy
							</Link>
						</Button>
						<EditProvider multi={multi} />
					</>
				}
			/>

			{!data ? (
				<Bento>
					<TileSkeleton span={7} lines={4} />
					<TileSkeleton span={5} lines={4} />
				</Bento>
			) : (
				<Bento>
					<FailoverNotice className="col-span-full" servers={data.servers} />
					<Tile
						span={7}
						title="Providers"
						description={
							multi
								? "Dokploy connects over the preferred network and fails over to the other active ones."
								: "Dokploy manages only the provider marked active."
						}
					>
						{data.providers.length === 0 ? (
							<EmptyState
								icon={Network}
								title="No provider yet"
								description="Add NetBird, Tailscale or Headscale to join your servers to one private network."
								className="border-0 px-0 py-1"
							/>
						) : (
							<ul className="flex flex-col divide-y divide-border/70">
								{data.providers.map((provider) => (
									<li
										key={provider.id}
										className="flex min-w-0 flex-col gap-3 py-3 first:pt-0 last:pb-0"
									>
										<div className="flex min-w-0 items-center gap-3">
											<MeshIcon
												kind={provider.kind}
												className="size-5 shrink-0"
											/>
											<div className="min-w-0">
												<div className="flex items-center gap-2">
													<span className="truncate font-medium">
														{provider.name}
													</span>
													{provider.active ? (
														<Badge variant="green">active</Badge>
													) : (
														<Badge variant="outline">inactive</Badge>
													)}
													{multi && provider.active && provider.preferred && (
														<Badge variant="blue">preferred</Badge>
													)}
												</div>
												<p className="truncate text-[13px] text-muted-foreground">
													{KIND_LABEL[provider.kind]}
													{provider.kind === "tailscale"
														? ""
														: ` · ${provider.baseUrl}`}
													{multi
														? ` · ${provider.interface ?? "interface name not valid"}`
														: ""}
													{provider.lastSyncAt
														? ` · synced ${formatDistanceToNow(new Date(provider.lastSyncAt), { addSuffix: true })}`
														: ""}
												</p>
												{multi && provider.lastSyncError && (
													<p className="truncate text-[13px] text-destructive">
														Last sync failed: {provider.lastSyncError}
													</p>
												)}
											</div>
										</div>
										<div className="flex flex-wrap items-center gap-2">
											<Button
												variant="outline"
												size="sm"
												isLoading={test.isPending}
												onClick={async () => {
													await test
														.mutateAsync({ id: provider.id })
														.then((result) => toast.success(result.detail))
														.catch(fail);
												}}
											>
												Test
											</Button>
											<Button
												variant="outline"
												size="sm"
												isLoading={plan.isPending}
												onClick={async () => {
													await plan
														.mutateAsync({ id: provider.id })
														.then((result) =>
															setPreview(
																[
																	result.plan.create.length
																		? `Would create:\n  ${result.plan.create.join("\n  ")}`
																		: "Nothing to create.",
																	result.plan.remove.length
																		? `Would remove:\n  ${result.plan.remove.join("\n  ")}`
																		: "",
																	result.plan.keep.length
																		? `Already there:\n  ${result.plan.keep.join("\n  ")}`
																		: "",
																	...(result.plan.notes ?? []),
																	result.snippet
																		? `Paste this into your Headscale policy:\n${result.snippet}`
																		: "",
																]
																	.filter(Boolean)
																	.join("\n\n"),
															),
														)
														.catch(fail);
												}}
											>
												Preview changes
											</Button>
											{multi && (
												<Button
													variant="outline"
													size="sm"
													isLoading={
														syncOne.isPending &&
														syncOne.variables?.providerId === provider.id
													}
													onClick={async () => {
														await syncOne
															.mutateAsync({ providerId: provider.id })
															.then(async (result) => {
																toast.success(
																	`${provider.name}: ${result.matched} of ${result.peers} peers matched a server`,
																);
																await refresh();
															})
															.catch(async (error) => {
																fail(error);
																await refresh();
															});
													}}
												>
													<RefreshCw className="size-4" />
													Sync
												</Button>
											)}
											{multi && !provider.active && (
												<Button
													size="sm"
													onClick={async () => {
														await setNetworkActive
															.mutateAsync({ id: provider.id, active: true })
															.then(async () => {
																toast.success(`${provider.name} is on`);
																await refresh();
															})
															.catch(fail);
													}}
												>
													Turn on
												</Button>
											)}
											{multi && provider.active && !provider.preferred && (
												<Button
													variant="outline"
													size="sm"
													onClick={async () => {
														await setPreferred
															.mutateAsync({ id: provider.id })
															.then(async () => {
																toast.success(
																	`Dokploy now connects over ${provider.name} first`,
																);
																await refresh();
															})
															.catch(fail);
													}}
												>
													Make preferred
												</Button>
											)}
											{multi && provider.active && (
												<Button
													variant="ghost"
													size="sm"
													onClick={async () => {
														await setNetworkActive
															.mutateAsync({ id: provider.id, active: false })
															.then(async () => {
																toast.success(`${provider.name} is off`);
																await refresh();
															})
															.catch(fail);
													}}
												>
													Turn off
												</Button>
											)}
											{!multi && !provider.active && (
												<Button
													size="sm"
													onClick={async () => {
														await setActive
															.mutateAsync({ id: provider.id })
															.then(async () => {
																toast.success(
																	`${provider.name} is now the active mesh`,
																);
																await utils.mesh.list.invalidate();
															})
															.catch(fail);
													}}
												>
													Use this one
												</Button>
											)}
											{!multi && provider.active && (
												<Button
													variant="ghost"
													size="sm"
													onClick={async () => {
														await setActive
															.mutateAsync({ id: null })
															.then(async () => {
																toast.success("No mesh is active now");
																await utils.mesh.list.invalidate();
															})
															.catch(fail);
													}}
												>
													Turn off
												</Button>
											)}
											<EditProvider provider={provider} multi={multi} />
											<DialogAction
												title={`Delete ${provider.name}?`}
												description="Servers stay in the mesh; Dokploy just stops managing it."
												type="destructive"
												onClick={async () => {
													await remove
														.mutateAsync({ id: provider.id })
														.then(async () => {
															toast.success("Deleted");
															await utils.mesh.list.invalidate();
														})
														.catch(fail);
												}}
											>
												<Button
													variant="danger"
													size="icon-sm"
													aria-label={`Delete ${provider.name}`}
												>
													<Trash2 className="size-4" />
												</Button>
											</DialogAction>
										</div>
									</li>
								))}
							</ul>
						)}
					</Tile>

					{active ? (
						<Tile
							span={5}
							title="Network status"
							description={KIND_LABEL[active.kind]}
							actions={
								<Button
									variant="outline"
									size="sm"
									isLoading={sync.isPending}
									onClick={async () => {
										await sync
											.mutateAsync()
											.then(async (result) => {
												toast.success(`${result.matched} peers matched`);
												await utils.mesh.list.invalidate();
											})
											.catch(fail);
									}}
								>
									<RefreshCw className="size-4" />
									Sync
								</Button>
							}
						>
							<KeyValueList>
								<KeyValue
									label={multi ? "Preferred network" : "Active provider"}
								>
									<span className="truncate">{active.name}</span>
								</KeyValue>
								<KeyValue label="Servers joined">
									<span className="tabular-nums">
										{joined.length} of {data.servers.length}
									</span>
								</KeyValue>
								<KeyValue label="Connected">
									<span className="tabular-nums">{connected}</span>
								</KeyValue>
								<KeyValue label="Last sync">
									{active.lastSyncAt
										? formatDistanceToNow(new Date(active.lastSyncAt), {
												addSuffix: true,
											})
										: "Never"}
								</KeyValue>
							</KeyValueList>
						</Tile>
					) : (
						<DetectedMesh />
					)}

					<Tile
						span={12}
						title="More than one network"
						description="Run two networks side by side, for example NetBird for daily access and Tailscale as a fallback."
					>
						<div className="flex flex-col">
							<SettingRow
								htmlFor="mesh-multi"
								label="Use more than one secure network"
								description="Several providers can be active. Dokploy connects over the preferred one and switches to another only when it doesn't connect."
								control={
									<Switch
										id="mesh-multi"
										checked={multi}
										disabled={saveSettings.isPending}
										onCheckedChange={(checked) =>
											changeSettings({ multiNetwork: checked })
										}
									/>
								}
							/>
							{multi && (
								<SettingRow
									htmlFor="mesh-public-fallback"
									label="Fall back to public addresses"
									description="Off by default: when every network is down, Dokploy stops instead of connecting over the internet."
									control={
										<Switch
											id="mesh-public-fallback"
											checked={data.settings.publicFallback}
											disabled={saveSettings.isPending}
											onCheckedChange={(checked) =>
												changeSettings({ publicFallback: checked })
											}
										/>
									}
								/>
							)}
						</div>
					</Tile>

					{preview && (
						<Tile span={12} title="Planned changes">
							<pre className="overflow-auto rounded-md bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap">
								{preview}
							</pre>
						</Tile>
					)}

					{active && (
						<Tile
							span={12}
							title="Servers"
							description={
								multi
									? "Join a server to each network you want it on. Dokploy reaches it over the preferred one."
									: `Join a server to put it on ${active.name}. Dokploy then reaches it over the mesh.`
							}
						>
							{multi ? (
								<MultiNetworkServers
									servers={data.servers}
									networks={everyNetwork}
									onJoin={async (serverId, providerId) => {
										await join
											.mutateAsync({ serverId, providerId, useForSsh: true })
											.then((result) =>
												toast.success(
													result.approvalId
														? "Waiting for approval"
														: "Joining — follow it in Activity",
												),
											)
											.catch(fail);
									}}
									onLeave={async (serverId, providerId, confirm) => {
										await leave
											.mutateAsync({ serverId, providerId, confirm })
											.then((result) =>
												toast.success(
													result.approvalId
														? "Waiting for approval"
														: "Leaving — follow it in Activity",
												),
											)
											.catch(fail);
									}}
								/>
							) : (
								<Table>
									<TableHeader>
										<TableRow className="hover:bg-transparent">
											<TableHead className="pl-0">Server</TableHead>
											<TableHead>Status</TableHead>
											<TableHead>Address</TableHead>
											<TableHead className="w-full">Client</TableHead>
											<TableHead className="pr-0">
												<span className="sr-only">Actions</span>
											</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{data.servers.map((row) => (
											<TableRow key={row.serverId}>
												<TableCell className="pl-0 font-medium">
													{row.name}
												</TableCell>
												<TableCell>
													<div className="flex items-center gap-2">
														{row.mesh ? (
															<Badge
																variant={
																	row.mesh.status === "connected"
																		? "green"
																		: "yellow"
																}
															>
																{row.mesh.status}
															</Badge>
														) : (
															<Badge variant="outline">not in the mesh</Badge>
														)}
														{row.mesh?.adopted && (
															<Badge variant="secondary">adopted</Badge>
														)}
													</div>
												</TableCell>
												<TableCell className="font-mono text-xs text-muted-foreground">
													{row.mesh?.meshIp
														? `${row.mesh.meshIp} · ${row.mesh.meshHostname}`
														: row.ipAddress}
												</TableCell>
												<TableCell className="text-muted-foreground">
													{row.mesh?.clientVersion ?? "—"}
												</TableCell>
												<TableCell className="pr-0 text-right">
													{row.mesh ? (
														<Button
															variant="outline"
															size="sm"
															onClick={async () => {
																await leave
																	.mutateAsync({ serverId: row.serverId })
																	.then((result) =>
																		toast.success(
																			result.approvalId
																				? "Waiting for approval"
																				: "Leaving — follow it in Activity",
																		),
																	)
																	.catch(fail);
															}}
														>
															Leave
														</Button>
													) : (
														<Button
															size="sm"
															onClick={async () => {
																await join
																	.mutateAsync({
																		serverId: row.serverId,
																		useForSsh: true,
																	})
																	.then((result) =>
																		toast.success(
																			result.approvalId
																				? "Waiting for approval"
																				: "Joining — follow it in Activity",
																		),
																	)
																	.catch(fail);
															}}
														>
															Join
														</Button>
													)}
												</TableCell>
											</TableRow>
										))}
									</TableBody>
								</Table>
							)}
						</Tile>
					)}
				</Bento>
			)}
		</PageContainer>
	);
};
