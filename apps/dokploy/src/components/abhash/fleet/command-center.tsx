import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import {
	AlertTriangle,
	Brush,
	PackageCheck,
	Play,
	RefreshCw,
	Search,
	ServerIcon,
	ShieldAlert,
	Terminal,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
	Stat,
	StatStrip,
	StatStripSkeleton,
} from "~/components/dashboard/analytics/observe-ui";
import { InfoTooltip } from "~/components/shared/info-tooltip";
import { Bento, EmptyState, Tile } from "~/components/shared/layout";
import { PageHeader } from "~/components/shared/page-header";
import {
	SelectionAction,
	SelectionBar,
	useSelection,
} from "~/components/shared/selection-bar";
import { TileSkeleton } from "~/components/shared/skeletons";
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
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { Textarea } from "~/components/ui/textarea";
import { api, type RouterOutputs } from "~/utils/api";

// Not a value a user can give a tag.
const ALL_TAGS = "\u0000all";

type Fleet = RouterOutputs["fleet"]["list"];
type Row = Fleet["servers"][number];
type Health = NonNullable<Row["meta"]>["health"];

const fail = (error: Error) => toast.error(error.message);

const HEALTH: Record<
	Health,
	{ label: string; variant: "green" | "yellow" | "red" | "outline" }
> = {
	online: { label: "online", variant: "green" },
	degraded: { label: "degraded", variant: "yellow" },
	offline: { label: "offline", variant: "red" },
	unknown: { label: "unknown", variant: "outline" },
};

const HEALTH_ORDER: Health[] = ["online", "degraded", "offline", "unknown"];

/** Problems first when sorting by status. */
const HEALTH_RANK: Record<Health, number> = {
	offline: 0,
	degraded: 1,
	unknown: 2,
	online: 3,
};

type SortKey = "name" | "status" | "lastSeen";

/** Commands that can take a server out, typed out to confirm. */
const DANGEROUS =
	/\b(rm\s+-rf\s+\/(?!\w)|mkfs|dd\s+if=|shutdown|reboot|halt|iptables\s+-F|ufw\s+--force\s+reset|docker\s+system\s+prune\s+-a)/;

const RunCommand = ({
	servers,
	selected,
}: {
	servers: Row[];
	selected: string[];
}) => {
	const [open, setOpen] = useState(false);
	const [command, setCommand] = useState("");
	const [mode, setMode] = useState<"parallel" | "rolling" | "serial">(
		"rolling",
	);
	const [batchSize, setBatchSize] = useState("5");
	const [stopOnFailure, setStopOnFailure] = useState(true);
	const [confirm, setConfirm] = useState("");
	const run = api.fleet.run.useMutation();
	const dangerous = DANGEROUS.test(command);
	const names = servers
		.filter((server) => selected.includes(server.serverId))
		.map((server) => server.name);

	return (
		<>
			<SelectionAction onClick={() => setOpen(true)}>
				<Terminal className="size-4" />
				Run command on {selected.length}
			</SelectionAction>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="sm:max-w-2xl">
					<DialogHeader>
						<DialogTitle>Run on {selected.length} server(s)</DialogTitle>
						<DialogDescription className="truncate">
							{names.join(", ")}
						</DialogDescription>
					</DialogHeader>
					<Textarea
						rows={5}
						spellCheck={false}
						className="font-mono text-xs"
						placeholder="docker ps"
						value={command}
						onChange={(event) => setCommand(event.target.value)}
					/>
					<div className="grid gap-3 sm:grid-cols-3">
						<div className="flex flex-col gap-1.5">
							<Label>How</Label>
							<Select
								value={mode}
								onValueChange={(value) =>
									setMode(value as "parallel" | "rolling" | "serial")
								}
							>
								<SelectTrigger>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="rolling">In batches</SelectItem>
									<SelectItem value="serial">One at a time</SelectItem>
									<SelectItem value="parallel">All at once</SelectItem>
								</SelectContent>
							</Select>
						</div>
						{mode === "rolling" && (
							<div className="flex flex-col gap-1.5">
								<Label>Batch size</Label>
								<Input
									value={batchSize}
									inputMode="numeric"
									onChange={(event) => setBatchSize(event.target.value)}
								/>
							</div>
						)}
						<div className="flex items-end justify-between gap-2 rounded-md p-3 bg-muted/40">
							<span className="text-sm">Stop on first failure</span>
							<Switch
								checked={stopOnFailure}
								onCheckedChange={setStopOnFailure}
							/>
						</div>
					</div>
					{dangerous && (
						<div className="flex flex-col gap-2 rounded-md border border-destructive/40 p-3 text-sm text-destructive">
							<span className="flex items-center gap-2">
								<AlertTriangle className="size-4" />
								This can destroy data. Type {selected.length} to confirm.
							</span>
							<Input
								value={confirm}
								placeholder={String(selected.length)}
								onChange={(event) => setConfirm(event.target.value)}
							/>
						</div>
					)}
					<DialogFooter>
						<Button
							isLoading={run.isPending}
							disabled={
								!command || (dangerous && confirm !== String(selected.length))
							}
							onClick={async () => {
								await run
									.mutateAsync({
										action: "exec",
										serverIds: selected,
										command,
										mode,
										batchSize: Number(batchSize) || 5,
										stopOnFailure,
									})
									.then((result) => {
										toast.success(
											result.approvalId
												? "Waiting for approval"
												: "Running — follow it in Activity",
										);
										setOpen(false);
										setCommand("");
										setConfirm("");
									})
									.catch(fail);
							}}
						>
							<Play className="size-4" />
							Run
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
};

export const CommandCenter = () => {
	const utils = api.useUtils();
	const { data, isLoading } = api.fleet.list.useQuery(undefined, {
		refetchInterval: 30_000,
	});
	const [filter, setFilter] = useState("");
	const [status, setStatus] = useState<Health | "all">("all");
	const [tag, setTag] = useState(ALL_TAGS);
	const [sort, setSort] = useState<SortKey>("name");
	const run = api.fleet.run.useMutation();
	const refresh = api.fleet.refresh.useMutation();
	const acceptKey = api.fleet.acceptHostKey.useMutation();

	const tags = useMemo(
		() =>
			[
				...new Set((data?.servers ?? []).flatMap((s) => s.meta?.tags ?? [])),
			].sort((a, b) => a.localeCompare(b)),
		[data],
	);
	// A tag removed elsewhere would otherwise filter out every server.
	useEffect(() => {
		if (tag !== ALL_TAGS && !tags.includes(tag)) setTag(ALL_TAGS);
	}, [tag, tags]);

	const servers = useMemo(() => {
		const needle = filter.trim().toLowerCase();
		const healthOf = (server: Row) => server.meta?.health ?? "unknown";
		const seenAt = (server: Row) =>
			server.meta?.lastSeenAt ? new Date(server.meta.lastSeenAt).getTime() : 0;
		return (data?.servers ?? [])
			.filter(
				(server) =>
					(status === "all" || healthOf(server) === status) &&
					(tag === ALL_TAGS || (server.meta?.tags ?? []).includes(tag)) &&
					(!needle ||
						[server.name, server.ipAddress, ...(server.meta?.tags ?? [])]
							.join(" ")
							.toLowerCase()
							.includes(needle)),
			)
			.sort((a, b) => {
				if (sort === "status") {
					const byHealth = HEALTH_RANK[healthOf(a)] - HEALTH_RANK[healthOf(b)];
					if (byHealth !== 0) return byHealth;
				}
				if (sort === "lastSeen") {
					const bySeen = seenAt(b) - seenAt(a);
					if (bySeen !== 0) return bySeen;
				}
				return a.name.localeCompare(b.name);
			});
	}, [data, filter, status, tag, sort]);

	const selection = useSelection(
		useMemo(() => servers.map((server) => server.serverId), [servers]),
	);
	const selected = selection.selected;

	const counts = useMemo(() => {
		const all = data?.servers ?? [];
		const by = (health: Health) =>
			all.filter((server) => (server.meta?.health ?? "unknown") === health)
				.length;
		return {
			total: all.length,
			online: by("online"),
			degraded: by("degraded"),
			offline: by("offline"),
			unknown: by("unknown"),
			maintenance: all.filter((server) => server.meta?.maintenance).length,
			hostKey: all.filter((server) => server.meta?.hostKeyMismatch).length,
		};
	}, [data]);

	const act = async (
		action: "patch" | "cleanup",
		extra: Record<string, unknown> = {},
	) => {
		await run
			.mutateAsync({ action, serverIds: selected, ...extra } as never)
			.then((result) =>
				toast.success(
					result.approvalId
						? "Waiting for approval"
						: "Started — follow it in Activity",
				),
			)
			.catch(fail);
	};

	return (
		<section className="flex flex-col gap-4">
			<PageHeader
				title={
					<span className="flex items-center gap-2">
						Command centre
						<InfoTooltip
							content={
								<span>
									Every server registered in this organization. The machine
									Dokploy itself runs on is not one of them until you add it:
									Dokploy runs in a container, so it reaches a server over SSH,
									including this one. Add it under Settings → Servers and it
									gets baselines, patching and cron here like the rest.
								</span>
							}
						/>
					</span>
				}
				description="Health, tags and actions for every server."
				actions={
					<div className="flex items-center gap-2">
						<Button
							variant="outline"
							size="icon"
							aria-label="Refresh servers"
							isLoading={refresh.isPending}
							onClick={async () => {
								await refresh
									.mutateAsync({})
									.then(async () => {
										await utils.fleet.list.invalidate();
									})
									.catch(fail);
							}}
						>
							<RefreshCw className="size-4" />
						</Button>
					</div>
				}
			/>

			{isLoading ? (
				<StatStripSkeleton />
			) : counts.total > 0 ? (
				<StatStrip>
					<Stat
						label="Servers"
						value={counts.total}
						caption={
							counts.maintenance > 0
								? `${counts.maintenance} in maintenance`
								: undefined
						}
					/>
					<Stat label="Online" value={counts.online} />
					<Stat
						label="Degraded or offline"
						value={counts.degraded + counts.offline}
						caption={`${counts.degraded} degraded · ${counts.offline} offline`}
					/>
					<Stat
						label="Unknown"
						value={counts.unknown}
						caption={
							counts.hostKey > 0
								? `${counts.hostKey} with a changed host key`
								: "Not checked yet"
						}
					/>
				</StatStrip>
			) : null}

			<div className="flex flex-wrap items-center gap-2">
				<div className="relative w-full sm:w-auto sm:min-w-56 sm:max-w-md sm:flex-1">
					<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
					<Input
						value={filter}
						placeholder="Filter servers"
						aria-label="Filter servers"
						className="pl-8"
						onChange={(event) => setFilter(event.target.value)}
					/>
				</div>
				<Tabs
					value={status}
					onValueChange={(value) => setStatus(value as Health | "all")}
					className="max-w-full"
				>
					<TabsList
						variant="segmented"
						aria-label="Filter by status"
						className="max-w-full justify-start overflow-x-auto no-scrollbar"
					>
						<TabsTrigger value="all">All</TabsTrigger>
						{HEALTH_ORDER.map((health) => (
							<TabsTrigger key={health} value={health} className="capitalize">
								{health}
								<span className="tabular-nums text-muted-foreground">
									{counts[health]}
								</span>
							</TabsTrigger>
						))}
					</TabsList>
				</Tabs>
				{tags.length > 0 && (
					<Select value={tag} onValueChange={setTag}>
						<SelectTrigger
							className="w-auto min-w-32"
							aria-label="Filter by tag"
						>
							<SelectValue placeholder="All tags" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL_TAGS}>All tags</SelectItem>
							{tags.map((entry) => (
								<SelectItem key={entry} value={entry}>
									{entry}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				)}
				<Select
					value={sort}
					onValueChange={(value) => setSort(value as SortKey)}
				>
					<SelectTrigger
						className="w-auto min-w-36 sm:ml-auto"
						aria-label="Sort servers"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="name">Name</SelectItem>
						<SelectItem value="status">Status</SelectItem>
						<SelectItem value="lastSeen">Last seen</SelectItem>
					</SelectContent>
				</Select>
			</div>

			<SelectionBar selection={selection} noun="server">
				<SelectionAction onClick={() => act("cleanup")}>
					<Brush className="size-4" />
					Reclaim disk
				</SelectionAction>
				<SelectionAction
					onClick={() => act("patch", { batchSize: 1, reboot: true })}
				>
					<PackageCheck className="size-4" />
					Patch
				</SelectionAction>
				<RunCommand servers={servers} selected={selected} />
			</SelectionBar>

			{isLoading ? (
				<Bento>
					<TileSkeleton span={4} lines={2} />
					<TileSkeleton span={4} lines={2} />
					<TileSkeleton span={4} lines={2} />
				</Bento>
			) : servers.length === 0 ? (
				(data?.servers ?? []).length === 0 ? (
					<EmptyState
						icon={ServerIcon}
						title="No servers yet"
						description="Add a server under Settings, Servers to see its health and run actions on it here."
						action={
							<Button asChild variant="outline" size="sm">
								<Link to="/dashboard/settings/servers">Add a server</Link>
							</Button>
						}
					/>
				) : (
					<EmptyState
						icon={Search}
						title="No servers match the filters"
						description="Try another name, address, status or tag."
					/>
				)
			) : null}

			{servers.length > 0 && (
				<Bento>
					{servers.map((server) => {
						const meta = server.meta;
						const health = HEALTH[meta?.health ?? "unknown"];
						const facts = meta?.facts;
						return (
							<Tile
								key={server.serverId}
								span={4}
								title={
									<span className="flex min-w-0 items-center gap-2.5">
										<Checkbox
											checked={selection.isSelected(server.serverId)}
											onCheckedChange={(checked) =>
												selection.toggle(server.serverId, checked === true)
											}
											aria-label={`Select ${server.name}`}
										/>
										<span className="truncate">{server.name}</span>
									</span>
								}
								description={
									<span className="font-mono text-xs">
										{server.username}@{server.ipAddress}:{server.port}
									</span>
								}
								actions={<Badge variant={health.variant}>{health.label}</Badge>}
								footer={
									<>
										{meta?.hostKeyMismatch && (
											<Button
												variant="outline"
												size="sm"
												onClick={async () => {
													await acceptKey
														.mutateAsync({ serverId: server.serverId })
														.then(async () => {
															toast.success("New host key accepted");
															await utils.fleet.list.invalidate();
														})
														.catch(fail);
												}}
											>
												Accept new key
											</Button>
										)}
										<Button
											variant="ghost"
											size="sm"
											onClick={async () => {
												await run
													.mutateAsync({
														action: "bootstrap",
														serverId: server.serverId,
														baseline: true,
														hardenSsh: true,
														installDocker: false,
													})
													.then((result) =>
														toast.success(
															result.approvalId
																? "Waiting for approval"
																: "Applying the baseline — follow it in Activity",
														),
													)
													.catch(fail);
											}}
										>
											Apply baseline
										</Button>
									</>
								}
							>
								<p className="text-[13px] leading-5 text-muted-foreground">
									{[
										facts?.os,
										facts?.dockerVersion
											? `docker ${facts.dockerVersion}`
											: undefined,
										facts?.diskUsedPercent != null
											? `disk ${facts.diskUsedPercent}%`
											: undefined,
										meta?.lastSeenAt
											? `seen ${formatDistanceToNow(new Date(meta.lastSeenAt), { addSuffix: true })}`
											: "never reached",
									]
										.filter(Boolean)
										.join(" · ")}
								</p>
								{meta?.healthMessage ? (
									<p className="text-[13px] leading-5 text-muted-foreground">
										{meta.healthMessage}
									</p>
								) : null}
								{(meta?.environmentLabel ||
									meta?.maintenance ||
									meta?.hostKeyMismatch ||
									(meta?.tags.length ?? 0) > 0) && (
									<div className="flex flex-wrap items-center gap-1.5">
										{meta?.environmentLabel && (
											<Badge variant="outline">{meta.environmentLabel}</Badge>
										)}
										{meta?.maintenance && (
											<Badge variant="orange">maintenance</Badge>
										)}
										{meta?.hostKeyMismatch && (
											<Badge variant="red">
												<ShieldAlert className="mr-1 size-3" />
												host key changed
											</Badge>
										)}
										{meta?.tags.map((tag) => (
											<Badge key={tag} variant="secondary">
												{tag}
											</Badge>
										))}
									</div>
								)}
							</Tile>
						);
					})}
				</Bento>
			)}
		</section>
	);
};
