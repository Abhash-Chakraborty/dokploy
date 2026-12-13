import {
	BadgeCheck,
	Laptop,
	MoreHorizontal,
	Pencil,
	Search,
	Server,
	ShieldCheck,
	Tags,
	TimerOff,
	Trash2,
	Users,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState, Tile } from "~/components/shared/layout";
import { MarqueeText } from "~/components/shared/marquee-text";
import { ScrollList } from "~/components/shared/scroll-list";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import {
	ago,
	Chip,
	fail,
	Highlight,
	NotOffered,
	type Overview,
	useNetworkScope,
	useScopedMutation,
} from "./network-shared";

type Device = RouterOutputs["secureNetwork"]["devices"]["items"][number];

type Edit =
	| { kind: "rename"; device: Device }
	| { kind: "groups"; device: Device }
	| { kind: "tags"; device: Device }
	| null;

const EditDialog = ({ edit, onClose }: { edit: Edit; onClose: () => void }) => {
	const utils = api.useUtils();
	const groups = api.secureNetwork.groups.useQuery(useNetworkScope(), {
		enabled: edit?.kind === "groups",
	});
	const [name, setName] = useState(edit?.device.name ?? "");
	const [tags, setTags] = useState(edit?.device.tags.join(", ") ?? "");
	const [picked, setPicked] = useState<string[]>(
		edit?.device.groups.map((group) => group.id) ?? [],
	);
	const done = async (message: string) => {
		toast.success(message);
		await utils.secureNetwork.devices.invalidate();
		await utils.secureNetwork.groups.invalidate();
		onClose();
	};
	const rename = useScopedMutation(
		api.secureNetwork.renameDevice.useMutation({
			onSuccess: () => done("Renamed"),
			onError: fail,
		}),
	);
	const setGroups = useScopedMutation(
		api.secureNetwork.setDeviceGroups.useMutation({
			onSuccess: () => done("Groups saved"),
			onError: fail,
		}),
	);
	const setTagsMutation = useScopedMutation(
		api.secureNetwork.setDeviceTags.useMutation({
			onSuccess: () => done("Tags saved"),
			onError: fail,
		}),
	);
	if (!edit) return null;
	const save = () => {
		if (edit.kind === "rename")
			rename.mutate({ id: edit.device.id, name: name.trim() });
		if (edit.kind === "groups")
			setGroups.mutate({ id: edit.device.id, groupIds: picked });
		if (edit.kind === "tags")
			setTagsMutation.mutate({
				id: edit.device.id,
				tags: tags
					.split(/[\s,]+/)
					.map((tag) => tag.trim())
					.filter(Boolean),
			});
	};
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) save();
				}}
			>
				<DialogHeader>
					<DialogTitle>
						{edit.kind === "rename"
							? `Rename ${edit.device.name}`
							: edit.kind === "groups"
								? `Groups of ${edit.device.name}`
								: `Tags of ${edit.device.name}`}
					</DialogTitle>
					<DialogDescription>
						{edit.kind === "rename"
							? "The name other devices see. It also changes its DNS name."
							: edit.kind === "groups"
								? "Access rules apply to groups, so this decides what the device can reach."
								: "Tags replace the device's owner in access rules. Each tag needs an owner in the policy file."}
					</DialogDescription>
				</DialogHeader>
				{edit.kind === "rename" && (
					<div className="flex flex-col gap-2">
						<Label htmlFor="device-name">Name</Label>
						<Input
							id="device-name"
							value={name}
							autoFocus
							onChange={(event) => setName(event.target.value)}
						/>
					</div>
				)}
				{edit.kind === "tags" && (
					<div className="flex flex-col gap-2">
						<Label htmlFor="device-tags">Tags</Label>
						<Input
							id="device-tags"
							value={tags}
							autoFocus
							placeholder="tag:web, tag:prod"
							onChange={(event) => setTags(event.target.value)}
						/>
					</div>
				)}
				{edit.kind === "groups" && (
					<ul className="flex max-h-72 flex-col gap-1 overflow-auto">
						{groups.isPending && <ListSkeleton rowHeight={36} columns={1} />}
						{groups.data?.items
							.filter((group) => !group.readOnly)
							.map((group) => (
								<li key={group.id}>
									<Label className="font-normal flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50">
										<Checkbox
											checked={picked.includes(group.id)}
											onCheckedChange={(checked) =>
												setPicked((list) =>
													checked
														? [...list, group.id]
														: list.filter((id) => id !== group.id),
												)
											}
										/>
										<span className="min-w-0 flex-1 truncate">
											{group.name}
										</span>
										<span className="text-xs text-muted-foreground tabular-nums">
											{group.members.length}
										</span>
									</Label>
								</li>
							))}
					</ul>
				)}
				<DialogFooter>
					<Button variant="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button
						onClick={save}
						isLoading={
							rename.isPending ||
							setGroups.isPending ||
							setTagsMutation.isPending
						}
					>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

export const DevicesTab = ({ overview }: { overview: Overview }) => {
	const utils = api.useUtils();
	const { data, isPending, error } = api.secureNetwork.devices.useQuery(
		useNetworkScope(),
	);
	const [query, setQuery] = useState("");
	const [edit, setEdit] = useState<Edit>(null);
	const caps = overview.capabilities;
	const refresh = () => utils.secureNetwork.devices.invalidate();
	const approve = useScopedMutation(
		api.secureNetwork.approveDevice.useMutation({
			onSuccess: async () => {
				toast.success("Approved");
				await refresh();
			},
			onError: fail,
		}),
	);
	const expiry = useScopedMutation(
		api.secureNetwork.setDeviceExpiry.useMutation({
			onSuccess: async (_, input) => {
				toast.success(input.disabled ? "Key expiry off" : "Key expiry on");
				await refresh();
			},
			onError: fail,
		}),
	);
	const remove = useScopedMutation(
		api.secureNetwork.removeDevice.useMutation({
			onSuccess: async () => {
				toast.success("Removed from the network");
				await refresh();
			},
			onError: fail,
		}),
	);
	const control = useScopedMutation(
		api.secureNetwork.setControlPeer.useMutation({
			onSuccess: async (result) => {
				toast.success(
					result.added
						? "Marked as Dokploy's machine and added to the control group"
						: "Marked as Dokploy's machine",
				);
				await utils.secureNetwork.overview.invalidate();
				await refresh();
			},
			onError: fail,
		}),
	);

	if (!isPending && data && !data.offered) {
		return <NotOffered what="a device list" kind={overview.provider.kind} />;
	}
	const servers = new Map(
		overview.servers.map((entry) => [entry.peerId, entry]),
	);
	const devices = (data?.items ?? []).filter((device) =>
		[device.name, device.ip, device.hostname ?? "", device.os ?? ""]
			.join(" ")
			.toLowerCase()
			.includes(query.toLowerCase()),
	);
	const pending = (data?.items ?? []).filter((device) => device.pending);

	return (
		<Tile
			span={12}
			title="Devices"
			description="Everything joined to the network. Servers should never expire; turn key expiry off for them."
			actions={
				<div className="relative">
					<Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<Input
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder="Search devices"
						aria-label="Search devices"
						className="h-8 w-56 pl-8"
					/>
				</div>
			}
		>
			<EditDialog
				key={edit ? `${edit.kind}-${edit.device.id}` : "none"}
				edit={edit}
				onClose={() => setEdit(null)}
			/>
			{error && <p className="text-sm text-destructive">{error.message}</p>}
			{pending.length > 0 && caps.approve && (
				<div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2.5 text-sm">
					<ShieldCheck className="size-4 text-amber-600 dark:text-amber-400" />
					<span className="min-w-0 flex-1">
						{pending.length} device{pending.length === 1 ? "" : "s"} waiting for
						approval: {pending.map((device) => device.name).join(", ")}
					</span>
				</div>
			)}
			{isPending ? (
				<ListSkeleton columns={5} />
			) : devices.length === 0 ? (
				query ? (
					<EmptyState
						icon={Search}
						title={`No device matches "${query}"`}
						description="Search looks at names, addresses and operating systems."
					/>
				) : (
					<EmptyState
						icon={Laptop}
						title="No devices yet"
						description="Join a server from the secure network settings, or create a join key for a laptop."
						hints={[
							"Servers join from Settings, Secure network",
							"Other devices join with a key from the Join keys tab",
						]}
					/>
				)
			) : (
				<ScrollList maxHeight="36rem" label="Devices">
					<Table>
						<TableHeader>
							<TableRow className="hover:bg-transparent">
								<TableHead className="pl-0">Device</TableHead>
								<TableHead>Status</TableHead>
								<TableHead>Address</TableHead>
								<TableHead>System</TableHead>
								<TableHead className="w-full">
									{overview.provider.kind === "netbird" ? "Groups" : "Tags"}
								</TableHead>
								<TableHead>Key expiry</TableHead>
								<TableHead className="pr-0">
									<span className="sr-only">Actions</span>
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{devices.map((device) => {
								const linked = servers.get(device.id);
								const isControl = overview.provider.controlPeerId === device.id;
								return (
									<TableRow key={device.id} className="t-route group">
										<TableCell className="max-w-72 pl-0">
											<div className="flex min-w-0 items-center gap-2.5">
												<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
													{linked || isControl ? (
														<Server className="size-4" aria-hidden />
													) : (
														<Laptop className="size-4" aria-hidden />
													)}
												</span>
												<div className="flex min-w-0 flex-col">
													<span className="flex items-center gap-1.5 truncate font-medium">
														<Highlight text={device.name} query={query} />
														{isControl && <Badge variant="blue">Dokploy</Badge>}
													</span>
													<MarqueeText
														className="text-xs text-muted-foreground"
														text={
															linked
																? `Server ${linked.name}`
																: (device.user ?? device.hostname ?? "")
														}
													/>
												</div>
											</div>
										</TableCell>
										<TableCell>
											<div className="flex flex-col gap-0.5">
												<span className="flex items-center gap-1.5 text-sm">
													<span
														className={cn(
															"size-2 rounded-full",
															device.pending
																? "bg-amber-500"
																: device.connected
																	? "bg-status-running"
																	: "bg-muted-foreground/40",
														)}
														aria-hidden
													/>
													{device.pending
														? "Waiting for approval"
														: device.connected
															? "Online"
															: "Offline"}
												</span>
												{!device.connected && device.lastSeen && (
													<span className="text-xs text-muted-foreground">
														Seen {ago(device.lastSeen)}
													</span>
												)}
											</div>
										</TableCell>
										<TableCell className="font-mono text-xs text-muted-foreground">
											<Highlight text={device.ip || "none"} query={query} />
										</TableCell>
										<TableCell className="text-xs text-muted-foreground">
											<div className="flex flex-col">
												<span>
													<Highlight
														text={device.os ?? "Unknown"}
														query={query}
													/>
												</span>
												{device.version && <span>{device.version}</span>}
											</div>
										</TableCell>
										<TableCell>
											<div className="flex flex-wrap gap-1">
												{[
													...device.groups.map((group) => group.name),
													...device.tags,
												].map((entry) => (
													<Chip
														key={entry}
														tone={
															entry.includes(`${overview.provider.prefix}-`)
																? "dokploy"
																: undefined
														}
													>
														{entry}
													</Chip>
												))}
											</div>
										</TableCell>
										<TableCell className="text-xs text-muted-foreground">
											{device.expiryDisabled === null
												? "Unknown"
												: device.expiryDisabled
													? "Never expires"
													: device.expiresAt
														? `Expires ${ago(device.expiresAt)}`
														: "Expires"}
										</TableCell>
										<TableCell className="pr-0 text-right">
											<div className="flex items-center justify-end gap-1">
												{device.pending && caps.approve && (
													<Button
														size="sm"
														isLoading={
															approve.isPending &&
															approve.variables?.id === device.id
														}
														onClick={() =>
															approve.mutate({
																id: device.id,
																name: device.name,
															})
														}
													>
														<BadgeCheck className="size-4" />
														Approve
													</Button>
												)}
												<DropdownMenu>
													<DropdownMenuTrigger asChild>
														<Button
															variant="ghost"
															size="icon-sm"
															aria-label={`Actions for ${device.name}`}
														>
															<MoreHorizontal className="size-4" />
														</Button>
													</DropdownMenuTrigger>
													<DropdownMenuContent align="end">
														{caps.rename && (
															<DropdownMenuItem
																onSelect={() =>
																	setEdit({ kind: "rename", device })
																}
															>
																<Pencil className="size-4" />
																Rename
															</DropdownMenuItem>
														)}
														{caps.setGroups && (
															<DropdownMenuItem
																onSelect={() =>
																	setEdit({ kind: "groups", device })
																}
															>
																<Users className="size-4" />
																Groups
															</DropdownMenuItem>
														)}
														{caps.setTags && (
															<DropdownMenuItem
																onSelect={() =>
																	setEdit({ kind: "tags", device })
																}
															>
																<Tags className="size-4" />
																Tags
															</DropdownMenuItem>
														)}
														{caps.expiry && device.expiryDisabled !== null && (
															<DropdownMenuItem
																onSelect={() =>
																	expiry.mutate({
																		id: device.id,
																		disabled: !device.expiryDisabled,
																	})
																}
															>
																<TimerOff className="size-4" />
																{device.expiryDisabled
																	? "Turn key expiry on"
																	: "Turn key expiry off"}
															</DropdownMenuItem>
														)}
														{!isControl && (
															<DropdownMenuItem
																onSelect={() =>
																	control.mutate({ peerId: device.id })
																}
															>
																<Server className="size-4" />
																This is Dokploy's machine
															</DropdownMenuItem>
														)}
														<DropdownMenuSeparator />
														<DialogAction
															title={`Remove ${device.name} from the network?`}
															description={
																linked
																	? `This is server ${linked.name}. It loses its mesh address at once and Dokploy can only reach it over its public address. To take a server out cleanly, use Leave in the secure network settings.`
																	: "It loses its mesh address at once. To come back it needs a new join key."
															}
															onClick={() =>
																remove.mutate({
																	id: device.id,
																	name: device.name,
																})
															}
														>
															<DropdownMenuItem
																variant="destructive"
																onSelect={(event) => event.preventDefault()}
																disabled={isControl}
															>
																<Trash2 className="size-4" />
																Remove
															</DropdownMenuItem>
														</DialogAction>
													</DropdownMenuContent>
												</DropdownMenu>
											</div>
										</TableCell>
									</TableRow>
								);
							})}
						</TableBody>
					</Table>
				</ScrollList>
			)}
		</Tile>
	);
};
