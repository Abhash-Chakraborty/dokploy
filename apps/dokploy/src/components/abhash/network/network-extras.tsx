import copy from "copy-to-clipboard";
import {
	Copy,
	Globe,
	KeyRound,
	Plus,
	Route,
	SearchCode,
	ShieldQuestion,
	Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	EmptyState,
	KeyValue,
	KeyValueList,
	Tile,
} from "~/components/shared/layout";
import { ScrollList } from "~/components/shared/scroll-list";
import { ListSkeleton, TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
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
import { api } from "~/utils/api";
import {
	ago,
	Chip,
	fail,
	NotOffered,
	type Overview,
	useNetworkScope,
	useScopedMutation,
} from "./network-shared";

export const RoutesTile = ({ overview }: { overview: Overview }) => {
	const utils = api.useUtils();
	const { data, isPending, error } = api.secureNetwork.routes.useQuery(
		useNetworkScope(),
	);
	const toggle = useScopedMutation(
		api.secureNetwork.setRouteEnabled.useMutation({
			onSuccess: async (_, input) => {
				toast.success(input.enabled ? "Route on" : "Route off");
				await utils.secureNetwork.routes.invalidate();
			},
			onError: fail,
		}),
	);
	const canToggle = overview.capabilities.toggleRoutes;
	return (
		<Tile
			span={12}
			title="Routes and exit nodes"
			description="Networks behind a device, and devices that can carry all traffic. Advertised ones wait for approval here."
		>
			{error && <p className="text-sm text-destructive">{error.message}</p>}
			{isPending ? (
				<ListSkeleton columns={3} />
			) : !data?.offered ? (
				<NotOffered what="routes" kind={overview.provider.kind} />
			) : data.items.length === 0 ? (
				<EmptyState
					icon={Route}
					title="No routes or exit nodes"
					description="A device that advertises a subnet or offers itself as an exit node shows up here to approve."
					hints={[
						overview.provider.kind === "netbird"
							? "Add a route or network in network.json under Policy file"
							: "On the device: tailscale up --advertise-routes=10.0.0.0/24",
						"Approve it here once it shows up",
					]}
				/>
			) : (
				<ScrollList maxHeight="32rem" label="Routes">
					<ul className="flex flex-col">
						{data.items.map((route) => (
							<li
								key={route.id}
								className="t-route flex flex-wrap items-center gap-3 border-b border-border/50 py-2.5 last:border-b-0"
							>
								<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
									{route.exitNode ? (
										<Globe className="size-4" aria-hidden />
									) : (
										<Route className="size-4" aria-hidden />
									)}
								</span>
								<div className="flex min-w-0 flex-1 flex-col">
									<span className="flex items-center gap-2 text-sm font-medium">
										<span className="truncate font-mono text-[13px]">
											{route.network}
										</span>
										{route.exitNode && <Badge variant="blue">exit node</Badge>}
										{route.pending && (
											<Badge variant="yellow">waiting for approval</Badge>
										)}
									</span>
									<span className="truncate text-xs text-muted-foreground">
										{[
											route.deviceName && `via ${route.deviceName}`,
											route.description,
										]
											.filter(Boolean)
											.join(" · ")}
									</span>
								</div>
								{route.groups?.length ? (
									<span className="hidden flex-wrap gap-1 sm:flex">
										{route.groups.map((group) => (
											<Chip key={group}>{group}</Chip>
										))}
									</span>
								) : null}
								{canToggle && !route.id.startsWith("network:") && (
									<Switch
										checked={route.enabled}
										disabled={toggle.isPending}
										aria-label={`${route.enabled ? "Turn off" : "Approve"} ${route.network}`}
										onCheckedChange={(enabled) =>
											toggle.mutate({
												route: {
													id: route.id,
													network: route.network,
													enabled: route.enabled,
													deviceId: route.deviceId,
													exitNode: route.exitNode,
													pending: route.pending,
												},
												enabled,
											})
										}
									/>
								)}
							</li>
						))}
					</ul>
				</ScrollList>
			)}
		</Tile>
	);
};

export const DnsTiles = ({ overview }: { overview: Overview }) => {
	const { data, isPending, error } = api.secureNetwork.dns.useQuery(
		useNetworkScope(),
	);
	if (isPending) {
		return (
			<>
				<TileSkeleton span={7} lines={4} />
				<TileSkeleton span={5} lines={3} />
			</>
		);
	}
	if (error) {
		return (
			<Tile span={12}>
				<AlertBlock type="error">{error.message}</AlertBlock>
			</Tile>
		);
	}
	if (!data?.offered || !data.dns) {
		return (
			<Tile span={12}>
				<NotOffered what="DNS settings" kind={overview.provider.kind} />
			</Tile>
		);
	}
	const dns = data.dns;
	return (
		<>
			<Tile
				span={7}
				title="Nameservers"
				description={
					overview.provider.kind === "netbird"
						? "Nameserver groups and the devices they apply to. Change them in network.json."
						: "The resolvers devices use when DNS is managed by the network."
				}
			>
				{dns.note && <AlertBlock type="info">{dns.note}</AlertBlock>}
				{dns.nameservers.length === 0 ? (
					<EmptyState
						icon={SearchCode}
						title="No nameservers set"
						description="Devices keep using their own resolvers."
					/>
				) : (
					<ScrollList maxHeight="32rem" label="Nameservers">
						<ul className="flex flex-col">
							{dns.nameservers.map((group) => (
								<li
									key={group.id}
									className="flex flex-wrap items-center gap-3 border-b border-border/50 py-2.5 last:border-b-0"
								>
									<div className="flex min-w-0 flex-1 flex-col gap-1">
										<span className="flex items-center gap-2 text-sm font-medium">
											{group.name}
											{!group.enabled && <Badge variant="outline">off</Badge>}
										</span>
										<span className="flex flex-wrap gap-1">
											{group.servers.map((entry) => (
												<Chip key={entry}>{entry}</Chip>
											))}
										</span>
									</div>
									<span className="text-xs text-muted-foreground">
										{group.domains.length
											? group.domains.join(", ")
											: "All domains"}
										{group.groups?.length
											? ` · for ${group.groups.join(", ")}`
											: ""}
									</span>
								</li>
							))}
						</ul>
					</ScrollList>
				)}
			</Tile>
			<Tile
				span={5}
				title="Names"
				description="How devices find each other by name."
			>
				<KeyValueList>
					{dns.magicDns !== undefined && (
						<KeyValue label="MagicDNS">{dns.magicDns ? "On" : "Off"}</KeyValue>
					)}
					<KeyValue label="Search domains">
						{dns.searchDomains.length ? (
							<span className="flex flex-wrap gap-1">
								{dns.searchDomains.map((entry) => (
									<Chip key={entry}>{entry}</Chip>
								))}
							</span>
						) : (
							"None"
						)}
					</KeyValue>
				</KeyValueList>
			</Tile>
		</>
	);
};

const NewKeyDialog = ({
	overview,
	onClose,
}: {
	overview: Overview;
	onClose: () => void;
}) => {
	const utils = api.useUtils();
	const groups = api.secureNetwork.groups.useQuery(useNetworkScope());
	const [name, setName] = useState("");
	const [reusable, setReusable] = useState(false);
	const [days, setDays] = useState(1);
	const [assign, setAssign] = useState<string>("none");
	const [created, setCreated] = useState<string | null>(null);
	const create = useScopedMutation(
		api.secureNetwork.createKey.useMutation({
			onSuccess: async (result) => {
				setCreated(result.key);
				await utils.secureNetwork.keys.invalidate();
			},
			onError: fail,
		}),
	);
	const options = (groups.data?.items ?? []).filter(
		(group) => !group.readOnly || overview.provider.kind !== "netbird",
	);
	const submit = () =>
		create.mutate({
			name: name.trim(),
			reusable,
			expiresInDays: days,
			assigns: assign === "none" ? [] : [assign],
		});
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent
				onKeyDown={(event) => {
					if (
						event.key === "Enter" &&
						(event.ctrlKey || event.metaKey) &&
						!created
					)
						submit();
				}}
			>
				<DialogHeader>
					<DialogTitle>
						{created ? "Copy the key now" : "New join key"}
					</DialogTitle>
					<DialogDescription>
						{created
							? "It is shown once and Dokploy doesn't keep it."
							: "A device runs the client with this key to join the network."}
					</DialogDescription>
				</DialogHeader>
				{created ? (
					<div className="flex items-center gap-2">
						<Input readOnly value={created} className="font-mono text-xs" />
						<Button
							variant="outline"
							size="icon"
							aria-label="Copy key"
							onClick={() => {
								copy(created);
								toast.success("Copied");
							}}
						>
							<Copy className="size-4" />
						</Button>
					</div>
				) : (
					<div className="flex flex-col gap-4">
						<div className="flex flex-col gap-2">
							<Label htmlFor="key-name">Name</Label>
							<Input
								id="key-name"
								value={name}
								autoFocus
								placeholder="office-laptops"
								onChange={(event) => setName(event.target.value)}
							/>
						</div>
						<div className="flex flex-col gap-2">
							<Label htmlFor="key-days">Expires after (days)</Label>
							<Input
								id="key-days"
								type="number"
								min={1}
								max={365}
								value={days}
								onChange={(event) =>
									setDays(
										Math.max(1, Math.min(365, Number(event.target.value) || 1)),
									)
								}
							/>
						</div>
						<div className="flex flex-col gap-2">
							<Label>
								New devices get{" "}
								{overview.provider.kind === "netbird" ? "group" : "tag"}
							</Label>
							<Select value={assign} onValueChange={setAssign}>
								<SelectTrigger>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="none">None</SelectItem>
									{options.map((group) => (
										<SelectItem key={group.id} value={group.id}>
											{group.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<Label className="font-normal flex items-center justify-between gap-3 text-sm">
							<span>
								Reusable
								<span className="block text-xs text-muted-foreground">
									Off: one device, then the key is spent.
								</span>
							</span>
							<Switch checked={reusable} onCheckedChange={setReusable} />
						</Label>
					</div>
				)}
				<DialogFooter>
					{created ? (
						<Button onClick={onClose}>Done</Button>
					) : (
						<>
							<Button variant="ghost" onClick={onClose}>
								Cancel
							</Button>
							<Button
								disabled={!name.trim()}
								isLoading={create.isPending}
								onClick={submit}
							>
								Create key
							</Button>
						</>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

export const KeysTile = ({ overview }: { overview: Overview }) => {
	const utils = api.useUtils();
	const { data, isPending, error } = api.secureNetwork.keys.useQuery(
		useNetworkScope(),
	);
	const [creating, setCreating] = useState(false);
	const revoke = useScopedMutation(
		api.secureNetwork.revokeKey.useMutation({
			onSuccess: async () => {
				toast.success("Key revoked");
				await utils.secureNetwork.keys.invalidate();
			},
			onError: fail,
		}),
	);
	return (
		<Tile
			span={12}
			title="Join keys"
			description="Keys that let a device join. Revoking one stops new joins; devices already in stay."
			actions={
				<Button size="sm" onClick={() => setCreating(true)}>
					<Plus className="size-4" />
					New key
				</Button>
			}
		>
			{creating && (
				<NewKeyDialog overview={overview} onClose={() => setCreating(false)} />
			)}
			{error && <p className="text-sm text-destructive">{error.message}</p>}
			{isPending ? (
				<ListSkeleton columns={4} />
			) : !data?.offered ? (
				<NotOffered what="join keys" kind={overview.provider.kind} />
			) : data.items.length === 0 ? (
				<EmptyState
					icon={KeyRound}
					title="No join keys"
					description="Dokploy makes a one-off key each time a server joins. Make one here for a laptop or a device Dokploy doesn't manage."
				/>
			) : (
				<ScrollList maxHeight="32rem" label="Join keys">
					<ul className="flex flex-col">
						{data.items.map((key) => (
							<li
								key={key.id}
								className="t-route group flex flex-wrap items-center gap-3 border-b border-border/50 py-2.5 last:border-b-0"
							>
								<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
									<KeyRound className="size-4" aria-hidden />
								</span>
								<div className="flex min-w-0 flex-1 flex-col">
									<span className="flex items-center gap-2 text-sm font-medium">
										<span className="truncate">{key.name}</span>
										<Badge variant={key.valid ? "green" : "outline"}>
											{key.revoked
												? "revoked"
												: key.valid
													? "valid"
													: "spent or expired"}
										</Badge>
										<Badge variant="outline">
											{key.reusable ? "reusable" : "one-off"}
										</Badge>
									</span>
									<span className="truncate text-xs text-muted-foreground">
										{[
											key.expiresAt && `expires ${ago(key.expiresAt)}`,
											key.usedTimes !== undefined && `used ${key.usedTimes}×`,
										]
											.filter(Boolean)
											.join(" · ")}
									</span>
								</div>
								<span className="flex flex-wrap gap-1">
									{key.assigns.map((entry) => (
										<Chip key={entry}>{entry}</Chip>
									))}
								</span>
								{key.valid && (
									<DialogAction
										title={`Revoke ${key.name}?`}
										description="No new device can join with it. Devices that already joined stay in the network."
										onClick={() =>
											revoke.mutate({ id: key.id, name: key.name })
										}
									>
										<Button
											variant="danger"
											size="icon-sm"
											aria-label={`Revoke ${key.name}`}
										>
											<Trash2 className="size-4" />
										</Button>
									</DialogAction>
								)}
							</li>
						))}
					</ul>
				</ScrollList>
			)}
		</Tile>
	);
};

const NewPostureDialog = ({ onClose }: { onClose: () => void }) => {
	const utils = api.useUtils();
	const rules = api.secureNetwork.rules.useQuery(useNetworkScope());
	const [name, setName] = useState("");
	const [minVersion, setMinVersion] = useState("");
	const [countries, setCountries] = useState("");
	const [ranges, setRanges] = useState("");
	const [attachTo, setAttachTo] = useState("none");
	const create = useScopedMutation(
		api.secureNetwork.createPosture.useMutation({
			onSuccess: async () => {
				toast.success("Device check created");
				await utils.secureNetwork.postures.invalidate();
				await utils.secureNetwork.rules.invalidate();
				onClose();
			},
			onError: fail,
		}),
	);
	const list = (value: string) =>
		value
			.split(/[\s,]+/)
			.map((entry) => entry.trim())
			.filter(Boolean);
	const checks: Record<string, unknown> = {
		...(minVersion.trim()
			? { nb_version_check: { min_version: minVersion.trim() } }
			: {}),
		...(list(countries).length
			? {
					geo_location_check: {
						action: "allow",
						locations: list(countries).map((code) => ({
							country_code: code.toUpperCase(),
						})),
					},
				}
			: {}),
		...(list(ranges).length
			? { peer_network_range_check: { action: "allow", ranges: list(ranges) } }
			: {}),
	};
	const policies = [
		...new Map(
			(rules.data?.items ?? [])
				.filter((rule) => !rule.managed)
				.map((rule) => [rule.id, rule.name.split(" · ")[0] ?? rule.name]),
		),
	];
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>New device check</DialogTitle>
					<DialogDescription>
						A device must pass every check you fill in before a policy that uses
						it lets it through.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-4">
					<div className="flex flex-col gap-2">
						<Label htmlFor="posture-name">Name</Label>
						<Input
							id="posture-name"
							value={name}
							autoFocus
							onChange={(event) => setName(event.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor="posture-version">Lowest client version</Label>
						<Input
							id="posture-version"
							value={minVersion}
							placeholder="0.40.0"
							onChange={(event) => setMinVersion(event.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor="posture-geo">Allowed countries</Label>
						<Input
							id="posture-geo"
							value={countries}
							placeholder="DE, NL"
							onChange={(event) => setCountries(event.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor="posture-ranges">Allowed local networks</Label>
						<Input
							id="posture-ranges"
							value={ranges}
							placeholder="192.168.1.0/24"
							onChange={(event) => setRanges(event.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-2">
						<Label>Use it in policy</Label>
						<Select value={attachTo} onValueChange={setAttachTo}>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="none">Not yet</SelectItem>
								{policies.map(([id, label]) => (
									<SelectItem key={id} value={id}>
										{label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				</div>
				<DialogFooter>
					<Button variant="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button
						disabled={!name.trim() || Object.keys(checks).length === 0}
						isLoading={create.isPending}
						onClick={() =>
							create.mutate({
								name: name.trim(),
								checks,
								attachTo: attachTo === "none" ? undefined : attachTo,
							})
						}
					>
						Create
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

const describeChecks = (checks: Record<string, unknown>) =>
	Object.entries(checks).map(([key, value]) => {
		const label: Record<string, string> = {
			nb_version_check: "Client version",
			os_version_check: "OS version",
			geo_location_check: "Location",
			peer_network_range_check: "Local network",
			process_check: "Running process",
			rules: "Rules",
		};
		return `${label[key] ?? key}: ${JSON.stringify(value)
			.replace(/["{}[\]]/g, "")
			.slice(0, 120)}`;
	});

export const PosturesTile = ({ overview }: { overview: Overview }) => {
	const { data, isPending, error } = api.secureNetwork.postures.useQuery(
		useNetworkScope(),
	);
	const [creating, setCreating] = useState(false);
	const isNetbird = overview.provider.kind === "netbird";
	return (
		<Tile
			span={12}
			title="Device checks"
			description={
				isNetbird
					? "Posture checks: client version, OS, location or local network a device needs before a policy lets it in."
					: "Postures from the policy file. Grants use them with srcPosture."
			}
			actions={
				isNetbird ? (
					<Button size="sm" variant="outline" onClick={() => setCreating(true)}>
						<Plus className="size-4" />
						New check
					</Button>
				) : undefined
			}
		>
			{creating && <NewPostureDialog onClose={() => setCreating(false)} />}
			{error && <p className="text-sm text-destructive">{error.message}</p>}
			{isPending ? (
				<ListSkeleton columns={2} />
			) : !data?.offered ? (
				<NotOffered what="device checks" kind={overview.provider.kind} />
			) : data.items.length === 0 ? (
				<EmptyState
					icon={ShieldQuestion}
					title="No device checks"
					description={
						isNetbird
							? "Without checks, any device in an allowed group gets through."
							: "Add a postures section to the policy file to require a client version or OS."
					}
				/>
			) : (
				<ScrollList maxHeight="32rem" label="Device checks">
					<ul className="flex flex-col">
						{data.items.map((posture) => (
							<li
								key={posture.id}
								className="flex flex-wrap items-start gap-3 border-b border-border/50 py-2.5 last:border-b-0"
							>
								<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
									<ShieldQuestion className="size-4" aria-hidden />
								</span>
								<div className="flex min-w-0 flex-1 flex-col gap-0.5">
									<span className="text-sm font-medium">{posture.name}</span>
									{describeChecks(posture.checks).map((line) => (
										<span
											key={line}
											className="truncate text-xs text-muted-foreground"
										>
											{line}
										</span>
									))}
								</div>
								<span className="text-xs text-muted-foreground">
									{posture.usedBy?.length
										? `Used by ${posture.usedBy.join(", ")}`
										: "Not used yet"}
								</span>
							</li>
						))}
					</ul>
				</ScrollList>
			)}
		</Tile>
	);
};
