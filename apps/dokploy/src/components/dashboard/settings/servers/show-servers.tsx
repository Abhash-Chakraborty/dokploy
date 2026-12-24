import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import copy from "copy-to-clipboard";
import {
	Activity,
	ArrowRightLeft,
	ListChecks as BaselineIcon,
	Database,
	Eraser,
	LifeBuoy,
	LockKeyhole,
	MoreHorizontal,
	PackagePlus,
	Pencil,
	RotateCcw,
	Search,
	ServerIcon,
	Settings2,
	ShieldCheck,
	Terminal,
	Trash2,
	Wrench,
} from "lucide-react";
import {
	type ComponentProps,
	lazy,
	type ReactNode,
	Suspense,
	useMemo,
	useState,
} from "react";
import { toast } from "sonner";
import {
	AcceptHostKey,
	FleetBulkActions,
	useApplyBaseline,
} from "~/components/abhash/fleet/fleet-actions";
import { JobsOffBanner } from "~/components/abhash/jobs/jobs-off-banner";
import {
	type ConnectPath,
	FailoverBadge,
	FailoverNotice,
} from "~/components/abhash/mesh/failover-notice";
import { SharedCiBadge } from "~/components/abhash/security/runner-isolation";
import { ReservedBadge } from "~/components/abhash/servers/reserved";
import { ContainerLogsSheet } from "~/components/abhash/upkeep/container-logs-sheet";
import { Bento, EmptyState, StatTile } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import {
	headerCheckState,
	SelectionBar,
	useSelection,
} from "~/components/shared/selection-bar";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { TerminalModal } from "../web-server/terminal-modal";
import { ShowServerActions } from "./actions/show-server-actions";
import {
	CleanupSummaryTile,
	formatBytes,
	ServerCleanup,
} from "./cleanup/server-cleanup";
import { DeleteServerModal } from "./delete-server-modal";
import {
	DriftWarning,
	formatMb,
	HostingFigure,
	LoadCell,
	Usage,
} from "./fleet-cells";
import { HandleServers } from "./handle-servers";
import { MoveAllServices } from "./move-all-services";
import { ShowServerSecurity } from "./security/show-server-security";
import { SetupServer } from "./setup-server";
import { ShowMonitoringModal } from "./show-monitoring-modal";
import { type TraefikTarget, UpdateTraefikAll } from "./update-traefik-all";
import { WelcomeSubscription } from "./welcome-stripe/welcome-subscription";

const ServerAccess = lazy(() =>
	import("~/components/abhash/host-access/server-access").then((m) => ({
		default: m.ServerAccess,
	})),
);

type FleetRow = RouterOutputs["server"]["fleetOverview"]["servers"][number];
type ServerRecord = RouterOutputs["server"]["all"][number];

// Not a value a user can give a tag.
const ALL_TAGS = "\u0000all";

const ROLE_LABEL: Record<string, string> = {
	deploy: "deploy",
	build: "build",
	both: "build + deploy",
};

const HEALTH_VARIANT = {
	online: "green",
	degraded: "yellow",
	offline: "red",
	unknown: "outline",
} as const;

const RowAction = ({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) => (
	<Tooltip>
		<TooltipTrigger asChild>{children}</TooltipTrigger>
		<TooltipContent>{label}</TooltipContent>
	</Tooltip>
);

const iconButton = "size-8 text-muted-foreground hover:text-foreground";

// Every row reserves the same slots, so each action lines up in a column even
// when a row does not offer it.
const Slot = ({ children }: { children?: ReactNode }) =>
	children ? <>{children}</> : <span aria-hidden className="size-8" />;

// Opens a dialog from a menu row: the dialog's trigger passes its click
// handler and ref through these props, and preventDefault keeps the menu from
// closing before the dialog mounts.
const MenuEntry = ({
	icon: Icon,
	label,
	danger,
	className,
	...props
}: Omit<ComponentProps<typeof DropdownMenuItem>, "children"> & {
	icon: typeof Terminal;
	label: string;
	danger?: boolean;
}) => (
	<DropdownMenuItem
		{...props}
		onSelect={(e) => e.preventDefault()}
		variant={danger ? "destructive" : "default"}
		className={className}
	>
		<Icon className="size-4" />
		{label}
	</DropdownMenuItem>
);

const MoreMenu = ({
	name,
	children,
}: {
	name: string;
	children: ReactNode;
}) => (
	<DropdownMenu>
		<DropdownMenuTrigger asChild>
			<Button
				variant="ghost"
				size="icon"
				className={iconButton}
				aria-label={`More actions for ${name}`}
				title="More actions"
			>
				<MoreHorizontal className="size-4" />
			</Button>
		</DropdownMenuTrigger>
		<DropdownMenuContent align="end" className="w-64">
			{children}
		</DropdownMenuContent>
	</DropdownMenu>
);

const ServerMetaLine = ({
	health,
	healthMessage,
	maintenance,
	hostKeyMismatch,
	tags,
	serverId,
	name,
	connectPath,
	networks = [],
}: {
	health?: keyof typeof HEALTH_VARIANT;
	healthMessage?: string | null;
	maintenance?: boolean;
	hostKeyMismatch?: boolean;
	tags: string[];
	serverId: string;
	name: string;
	connectPath?: ConnectPath | null;
	networks?: { name: string; meshIp: string | null; status: string }[];
}) => {
	const showHealth = health && health !== "online" && health !== "unknown";
	// With one network there is nothing to tell apart, so nothing is shown.
	const showNetworks = networks.length > 1;
	if (
		!showHealth &&
		!maintenance &&
		!hostKeyMismatch &&
		!connectPath &&
		!showNetworks &&
		tags.length === 0
	) {
		return null;
	}
	return (
		<span className="mt-1 flex flex-wrap items-center gap-1">
			{showHealth && (
				<Badge
					variant={HEALTH_VARIANT[health]}
					className="text-[10px]"
					title={healthMessage ?? undefined}
				>
					{health}
				</Badge>
			)}
			{maintenance && (
				<Badge variant="orange" className="text-[10px]">
					maintenance
				</Badge>
			)}
			{hostKeyMismatch && <AcceptHostKey serverId={serverId} />}
			<FailoverBadge name={name} path={connectPath} />
			{showNetworks &&
				networks.map((network) => (
					<Badge
						key={network.name}
						variant="outline"
						className="font-mono text-[10px]"
						title={`${network.name}: ${network.status}`}
					>
						{network.name} {network.meshIp ?? "—"}
						{network.status === "connected" ? "" : ` · ${network.status}`}
					</Badge>
				))}
			{tags.map((entry) => (
				<Badge key={entry} variant="outline" className="text-[10px]">
					{entry}
				</Badge>
			))}
		</span>
	);
};

export const ShowServers = () => {
	const navigate = useNavigate();
	const { success, terminal } = useSearch({ strict: false });
	const { data, isPending } = api.server.all.useQuery();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const { data: auth } = api.user.get.useQuery();
	const canManageAccess = auth?.role === "owner" || auth?.role === "admin";
	// Probing runs SSH against every server, so the rows render from the
	// database first and the live columns fill in when the probe returns.
	const {
		data: probe,
		isPending: isProbing,
		isFetching: isReprobing,
		refetch: reprobe,
	} = api.server.fleetOverview.useQuery(undefined, {
		refetchOnWindowFocus: false,
	});
	// Stored facts, refreshed on a schedule, so this costs no SSH round trip.
	// Members cannot read them, hence retry: false and the optional handling.
	const { data: fleet } = api.fleet.list.useQuery(undefined, {
		retry: false,
		refetchInterval: 30_000,
	});
	const meta = new Map(
		(fleet?.servers ?? []).map((row) => [row.serverId, row.meta]),
	);
	const networksOf = new Map(
		(fleet?.servers ?? []).map((row) => [row.serverId, row.networks]),
	);
	const isAdmin = !!fleet;
	const { data: logSizes, isPending: logsPending } = api.upkeep.logs.useQuery(
		undefined,
		{ enabled: isAdmin, retry: false, refetchOnWindowFocus: false },
	);
	const logsOf = new Map(
		(logSizes ?? []).map((row) => [row.serverId ?? "local", row]),
	);
	const logCell = (key: string, name: string) => {
		const entry = logsOf.get(key);
		return (
			<TableCell className="hidden text-right lg:table-cell">
				{!isAdmin ? (
					<span className="text-muted-foreground">—</span>
				) : logsPending ? (
					<span className="inline-block h-3 w-10 animate-pulse rounded bg-muted" />
				) : !entry || entry.bytes === null ? (
					<span className="text-muted-foreground">—</span>
				) : (
					<ContainerLogsSheet
						serverId={key === "local" ? null : key}
						serverName={name}
					>
						<button
							type="button"
							className="ml-auto flex flex-col items-end rounded-md px-1.5 py-0.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2"
							title="See each container's logs and trim them"
						>
							<span className="tabular-nums underline decoration-dotted decoration-muted-foreground/60 underline-offset-4">
								{formatBytes(entry.bytes)}
							</span>
							{entry.unlimited > 0 && (
								<span
									className="text-[11px] text-amber-500"
									title="These services write logs without a size cap. They get the default limits on their next deploy."
								>
									{entry.unlimited} without limits
								</span>
							)}
						</button>
					</ContainerLogsSheet>
				)}
			</TableCell>
		);
	};
	// Self-hosted, an inactive server is hosting without Docker or root:
	// a terminal and basic figures, but no deployments.
	const isExternal = (server: { serverStatus: string }) =>
		isCloud === false && server.serverStatus === "inactive";
	const applyBaseline = useApplyBaseline();
	const [filter, setFilter] = useState("");
	const [tag, setTag] = useState(ALL_TAGS);
	const tags = useMemo(
		() =>
			[
				...new Set((fleet?.servers ?? []).flatMap((s) => s.meta?.tags ?? [])),
			].sort((a, b) => a.localeCompare(b)),
		[fleet],
	);
	const provisioned = new Map<string, boolean>(
		(fleet?.servers ?? []).map((row) => [
			row.serverId,
			!!row.meta?.facts?.dockerVersion && row.meta?.facts?.swarm === "active",
		]),
	);

	const live = new Map<string | null, FleetRow>(
		(probe?.servers ?? []).map((row) => [row.serverId, row]),
	);
	const hostRow = live.get(null);
	const allServers = data ?? [];
	const needle = filter.trim().toLowerCase();
	const activeTag = tags.includes(tag) ? tag : ALL_TAGS;
	const servers = allServers.filter((server) => {
		const tagsOf = meta.get(server.serverId)?.tags ?? [];
		if (activeTag !== ALL_TAGS && !tagsOf.includes(activeTag)) return false;
		if (!needle) return true;
		return [
			server.name,
			server.ipAddress,
			server.username,
			server.serverType,
			...tagsOf,
		]
			.join(" ")
			.toLowerCase()
			.includes(needle);
	});
	const filtering = needle !== "" || activeTag !== ALL_TAGS;
	const selection = useSelection(
		useMemo(
			() =>
				servers
					.filter((server) => !isExternal(server))
					.map((server) => server.serverId),
			[servers],
		),
	);
	const dockerDrift = (probe?.drift.dockerVersions.length ?? 0) > 1;
	const traefikDrift = (probe?.drift.traefikVersions.length ?? 0) > 1;
	const traefikTargets: TraefikTarget[] = (probe?.servers ?? []).flatMap(
		(row) =>
			row.reachable && row.traefikVersion
				? [
						{
							serverId: row.serverId,
							name: row.name,
							version: row.traefikVersion,
						},
					]
				: [],
	);
	const unreachable = (probe?.servers ?? []).filter((row) => !row.reachable);
	const reachableCount = (probe?.servers.length ?? 0) - unreachable.length;
	const containersRunning = (probe?.servers ?? []).reduce(
		(sum, row) => sum + (row.containersRunning ?? 0),
		0,
	);
	const containersTotal = (probe?.servers ?? []).reduce(
		(sum, row) => sum + (row.containersTotal ?? 0),
		0,
	);
	const versionsLabel = (versions: string[] | undefined) =>
		!versions || versions.length === 0
			? "—"
			: versions.length === 1
				? versions[0]
				: `${versions.length} versions`;
	const probed = (value: ReactNode) =>
		isProbing ? <Skeleton className="my-1.5 h-5 w-14" /> : value;
	const buildServers = allServers.filter(
		(server) => server.serverType !== "deploy",
	).length;

	const summary = [
		`${allServers.length + (isCloud ? 0 : 1)} server${allServers.length + (isCloud ? 0 : 1) === 1 ? "" : "s"}`,
		unreachable.length > 0 ? `${unreachable.length} unreachable` : null,
		dockerDrift ? "Docker versions differ" : null,
		traefikDrift ? "Traefik versions differ" : null,
	]
		.filter(Boolean)
		.join(" · ");

	const liveCells = (row: FleetRow | undefined) => {
		if (!row) {
			return Array.from({ length: 7 }, (_, index) => (
				<TableCell
					key={index}
					className={cn(
						index >= 3 && "text-right",
						index < 4 && "hidden lg:table-cell",
					)}
				>
					{isProbing ? (
						<span className="inline-block h-3 w-10 animate-pulse rounded bg-muted" />
					) : (
						<span className="text-muted-foreground">—</span>
					)}
				</TableCell>
			));
		}
		return [
			<TableCell key="docker" className="hidden lg:table-cell">
				<span className="flex items-center gap-1.5 font-mono text-xs">
					{row.dockerVersion ?? "—"}
					{dockerDrift && row.dockerVersion && (
						<DriftWarning
							what="Docker"
							versions={probe?.drift.dockerVersions ?? []}
						/>
					)}
				</span>
			</TableCell>,
			<TableCell key="swarm" className="hidden text-xs lg:table-cell">
				{row.noDocker || row.external ? (
					<span className="text-muted-foreground">—</span>
				) : row.swarmState === "active" ? (
					<span className="text-muted-foreground">
						{row.swarmRole ?? "active"}
					</span>
				) : row.reachable ? (
					<span
						className="text-amber-500"
						title="Apply the baseline to join it to the swarm"
					>
						{row.swarmState || "not in swarm"}
					</span>
				) : (
					<span className="text-muted-foreground">—</span>
				)}
			</TableCell>,
			<TableCell key="traefik" className="hidden lg:table-cell">
				<span className="flex items-center gap-1.5 font-mono text-xs">
					{row.traefikVersion ?? "—"}
					{traefikDrift && row.traefikVersion && (
						<DriftWarning
							what="Traefik"
							versions={probe?.drift.traefikVersions ?? []}
						/>
					)}
				</span>
			</TableCell>,
			<TableCell
				key="containers"
				className="hidden text-right tabular-nums lg:table-cell"
			>
				{row.containersRunning === undefined ? (
					<span className="text-muted-foreground">—</span>
				) : (
					<>
						{row.containersRunning}
						<span className="text-muted-foreground">
							{" / "}
							{row.containersTotal ?? 0}
						</span>
					</>
				)}
			</TableCell>,
			<TableCell key="disk" className="text-right">
				{row.external ? (
					<HostingFigure
						mb={row.accountDiskMb}
						suffix="used"
						hint="Storage this account uses. The provider's limit isn't visible from here."
					/>
				) : (
					<Usage percent={row.diskUsedPercent} />
				)}
			</TableCell>,
			<TableCell key="memory" className="text-right">
				{row.external ? (
					<HostingFigure
						mb={row.processMemoryMb}
						suffix="limit"
						hint="Memory one process may use. On shared hosting the memory in use isn't visible."
					/>
				) : (
					<Usage percent={row.memUsedPercent} />
				)}
			</TableCell>,
			<TableCell key="load" className="text-right">
				<LoadCell perCore={row.loadPerCore} cores={row.cpuCores} />
			</TableCell>,
		];
	};

	// Macs run the GitHub runner natively and have no Docker by design, so
	// they get a neutral status and a runner summary instead of an error.
	const macSummary = (row: FleetRow) =>
		[
			row.osVersion ? `macOS ${row.osVersion}` : "macOS",
			row.noDocker ? "no Docker" : null,
			!row.macRunner
				? null
				: !row.macRunner.installed
					? "runner not installed"
					: row.macRunner.jobs > 0
						? `${row.macRunner.jobs} job${row.macRunner.jobs === 1 ? "" : "s"} running`
						: "runner ready",
		]
			.filter(Boolean)
			.join(" · ");

	const nameCell = (
		name: string,
		row: FleetRow | undefined,
		detail: ReactNode,
		badge?: ReactNode,
		extra?: ReactNode,
	) => (
		// max-w-0 with a width makes an auto-layout table truncate this cell
		// instead of letting a long probe error push the other columns away.
		<TableCell className="w-[34%] min-w-56 max-w-0 py-3">
			<div className="flex min-w-0 items-center gap-2.5">
				<span
					className={cn(
						"size-2 shrink-0 rounded-full",
						!row
							? "bg-muted-foreground/40"
							: row.noDocker
								? "bg-muted-foreground/60"
								: row.reachable
									? "bg-status-running"
									: "bg-status-failed",
					)}
					title={
						!row
							? "Probing"
							: row.noDocker
								? "macOS build host, no Docker by design"
								: row.reachable
									? "Reachable"
									: row.error
					}
				/>
				<div className="flex min-w-0 flex-col">
					<span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
						<span className="max-w-full truncate font-medium">{name}</span>
						{badge}
					</span>
					<span
						className={cn(
							"truncate text-xs",
							row && !row.reachable
								? "text-status-failed"
								: "text-muted-foreground",
						)}
						title={row && !row.reachable ? row.error : undefined}
					>
						{row && !row.reachable ? (
							row.error
						) : (
							<>
								{detail}
								{row?.os === "macos" ? ` · ${macSummary(row)}` : null}
							</>
						)}
					</span>
					{extra}
				</div>
			</div>
		</TableCell>
	);

	const capacity = (row: FleetRow | undefined) =>
		row?.cpuCores === undefined
			? null
			: [
					row.os === "macos" ? `${row.cpuCores} cores` : `${row.cpuCores} vCPU`,
					row.memoryTotalMb ? formatMb(row.memoryTotalMb) : null,
					row.diskTotalMb ? `${formatMb(row.diskTotalMb)} disk` : null,
				]
					.filter(Boolean)
					.join(" · ");

	const accessEntry = (serverId: string, name: string) =>
		isCloud || !canManageAccess ? null : (
			<Suspense fallback={null}>
				<ServerAccess serverId={serverId} serverName={name}>
					<MenuEntry
						icon={ShieldCheck}
						label="Access: users, exposure, rescue"
					/>
				</ServerAccess>
			</Suspense>
		);

	const adoptEntry = (server: string, show: boolean) =>
		show && permissions?.service.create ? (
			<DropdownMenuItem asChild>
				<Link to="/dashboard/adopt" search={{ server }}>
					<PackagePlus className="size-4" />
					Adopt containers
				</Link>
			</DropdownMenuItem>
		) : null;

	const cleanupEntry = (serverId: string | null, name: string) => (
		<ServerCleanup serverId={serverId} serverName={name}>
			<MenuEntry icon={Eraser} label="Cleanup: disk, caches, volumes" />
		</ServerCleanup>
	);

	const terminalLink = (
		<RowAction label="Terminal">
			<Button variant="ghost" size="icon" className={iconButton} asChild>
				<Link to="/dashboard/terminals">
					<Terminal className="size-4" />
				</Link>
			</Button>
		</RowAction>
	);

	const terminalButton = (server: ServerRecord) =>
		server.sshKeyId && permissions?.server.terminal ? (
			<RowAction label="Terminal">
				<span>
					<TerminalModal
						serverId={server.serverId}
						asButton
						defaultOpen={terminal === server.serverId}
					>
						<Button
							variant="ghost"
							size="icon"
							className={iconButton}
							aria-label={`Terminal on ${server.name}`}
						>
							<Terminal className="size-4" />
						</Button>
					</TerminalModal>
				</span>
			</RowAction>
		) : null;

	const serverActions = (server: ServerRecord) => {
		const isBuildServer = server.serverType === "build";
		const canDelete = permissions?.server.delete && !server.isCloudServer;
		if (isExternal(server)) {
			return (
				<>
					<Slot>{terminalButton(server)}</Slot>
					<Slot />
					{canDelete ? (
						<MoreMenu name={server.name}>
							<DeleteServerModal
								serverId={server.serverId}
								serverName={server.name}
							>
								<MenuEntry icon={Trash2} label="Remove from list" danger />
							</DeleteServerModal>
						</MoreMenu>
					) : (
						<Slot />
					)}
				</>
			);
		}
		if (server.serverStatus !== "active") return null;
		return (
			<>
				<Slot>{terminalButton(server)}</Slot>
				<RowAction label="Edit">
					<span>
						<HandleServers serverId={server.serverId}>
							<Button
								variant="ghost"
								size="icon"
								className={iconButton}
								aria-label={`Edit ${server.name}`}
							>
								<Pencil className="size-4" />
							</Button>
						</HandleServers>
					</span>
				</RowAction>
				{isCloud && server.sshKeyId && !isBuildServer && (
					<ShowMonitoringModal
						url={`http://${server.ipAddress}:${server?.metricsConfig?.server?.port}/metrics`}
						token={server?.metricsConfig?.server?.token}
					/>
				)}
				<MoreMenu name={server.name}>
					{accessEntry(server.serverId, server.name)}
					{server.sshKeyId && permissions?.server.read && (
						<ShowServerSecurity serverId={server.serverId}>
							<MenuEntry
								icon={LockKeyhole}
								label="Security: firewall, Fail2ban, SSH"
							/>
						</ShowServerSecurity>
					)}
					<SetupServer
						serverId={server.serverId}
						alreadyProvisioned={provisioned.get(server.serverId) ?? false}
					>
						<MenuEntry
							icon={Settings2}
							label={
								provisioned.get(server.serverId)
									? "Re-run setup"
									: "Set up server"
							}
						/>
					</SetupServer>
					{isAdmin && !isCloud && (
						<DropdownMenuItem onSelect={() => applyBaseline(server.serverId)}>
							<BaselineIcon className="size-4" />
							Apply baseline: swarm, firewall, SSH
						</DropdownMenuItem>
					)}
					{isAdmin &&
						server.sshKeyId &&
						cleanupEntry(server.serverId, server.name)}
					{server.sshKeyId && !isBuildServer && (
						<ShowServerActions serverId={server.serverId}>
							<MenuEntry icon={Activity} label="Web server actions" />
						</ShowServerActions>
					)}
					{server.sshKeyId && !isBuildServer && (
						<MoveAllServices
							serverId={server.serverId}
							serverName={server.name}
						>
							<MenuEntry icon={ArrowRightLeft} label="Move all services" />
						</MoveAllServices>
					)}
					{adoptEntry(server.serverId, !!server.sshKeyId && !isBuildServer)}
					{canDelete && (
						<>
							<DropdownMenuSeparator />
							<DeleteServerModal
								serverId={server.serverId}
								serverName={server.name}
							>
								<MenuEntry icon={Trash2} label="Delete server" danger />
							</DeleteServerModal>
						</>
					)}
				</MoreMenu>
			</>
		);
	};

	return (
		<PageContainer>
			{success && isCloud && <WelcomeSubscription />}
			<PageHeader
				title="Servers"
				description={
					isPending ? (
						<span className="t-skeleton inline-block h-3.5 w-40 rounded-md bg-muted align-middle" />
					) : (
						summary
					)
				}
				actions={
					<>
						<Button
							variant="ghost"
							size="sm"
							onClick={() => reprobe()}
							isLoading={isReprobing}
						>
							<RotateCcw className="size-4" />
							Re-probe
						</Button>
						{isAdmin && traefikDrift && (
							<UpdateTraefikAll
								targets={traefikTargets}
								onDone={() => reprobe()}
							/>
						)}
						{isAdmin && (
							<>
								<Button variant="ghost" size="sm" asChild>
									<Link to="/dashboard/upkeep">
										<Wrench className="size-4" />
										Upkeep
									</Link>
								</Button>
								<Button variant="ghost" size="sm" asChild>
									<Link to="/dashboard/recovery">
										<LifeBuoy className="size-4" />
										Recovery
									</Link>
								</Button>
							</>
						)}
						<Button variant="ghost" size="sm" asChild>
							<Link to="/dashboard/database-pool">
								<Database className="size-4" />
								Database pool
							</Link>
						</Button>
						{permissions?.service.create && (
							<Button variant="ghost" size="sm" asChild>
								<Link to="/dashboard/adopt">
									<PackagePlus className="size-4" />
									Adopt containers
								</Link>
							</Button>
						)}
						{permissions?.server.create && <HandleServers />}
					</>
				}
			/>
			{isCloud && (
				<button
					type="button"
					className="w-fit text-left text-sm text-muted-foreground underline underline-offset-2"
					onClick={() => {
						navigate({
							to: "/dashboard/servers",
							search: { success: true },
						});
					}}
				>
					Reset onboarding
				</button>
			)}
			<Bento>
				<StatTile
					label="Servers"
					value={
						isPending ? (
							<Skeleton className="my-1.5 h-5 w-10" />
						) : (
							allServers.length + (isCloud ? 0 : 1)
						)
					}
					hint={
						isPending
							? undefined
							: buildServers > 0
								? `${buildServers} build server${buildServers === 1 ? "" : "s"}`
								: isCloud
									? "Remote servers"
									: "Dokploy host and remote servers"
					}
				/>
				<StatTile
					label="Reachable"
					value={probed(
						<>
							{reachableCount}
							<span className="text-muted-foreground">
								{" / "}
								{probe?.servers.length ?? 0}
							</span>
						</>,
					)}
					hint={
						unreachable.length > 0
							? `${unreachable.length} unreachable`
							: isProbing
								? "Probing over SSH"
								: "Answered the last probe"
					}
				/>
				<StatTile
					label="Containers running"
					value={probed(containersRunning)}
					hint={isProbing ? undefined : `of ${containersTotal} on all servers`}
				/>
				<StatTile
					label="Docker"
					value={probed(
						<span className="font-mono text-xl">
							{versionsLabel(probe?.drift.dockerVersions)}
						</span>,
					)}
					hint={
						isProbing
							? undefined
							: `Traefik ${versionsLabel(probe?.drift.traefikVersions)}`
					}
				/>
				{isAdmin && <CleanupSummaryTile className="col-span-2" />}
			</Bento>
			{allServers.length > 0 && (
				<div className="flex flex-wrap items-center gap-2">
					<div className="relative w-full sm:w-auto sm:min-w-56 sm:max-w-md sm:flex-1">
						<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
						<Input
							value={filter}
							placeholder="Filter by name, address, user or tag"
							aria-label="Filter servers"
							className="pl-8"
							onChange={(event) => setFilter(event.target.value)}
						/>
					</div>
					{tags.length > 0 && (
						<Select value={activeTag} onValueChange={setTag}>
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
				</div>
			)}
			{isAdmin && selection.selected.length > 0 && (
				<JobsOffBanner feature="Fleet actions" />
			)}
			{isAdmin && (
				<SelectionBar selection={selection} noun="server">
					<FleetBulkActions servers={servers} selected={selection.selected} />
				</SelectionBar>
			)}
			<FailoverNotice
				servers={(fleet?.servers ?? []).map((row) => ({
					name: row.name,
					connectPath: row.meta?.connectPath,
				}))}
			/>
			<TooltipProvider delayDuration={200}>
				{isPending ? (
					<ListSkeleton rowHeight={57} columns={7} />
				) : (
					<div className="w-full overflow-x-auto">
						<Table className="[&_td:first-child]:pl-0 [&_th:first-child]:pl-0">
							<TableHeader>
								<TableRow>
									{isAdmin && (
										<TableHead className="w-8">
											<Checkbox
												checked={headerCheckState(selection)}
												onCheckedChange={(checked) =>
													checked ? selection.selectAll() : selection.clear()
												}
												aria-label="Select all servers"
											/>
										</TableHead>
									)}
									<TableHead>Server</TableHead>
									<TableHead className="hidden lg:table-cell">Docker</TableHead>
									<TableHead className="hidden lg:table-cell">Swarm</TableHead>
									<TableHead className="hidden lg:table-cell">
										Traefik
									</TableHead>
									<TableHead className="hidden text-right lg:table-cell">
										Containers
									</TableHead>
									<TableHead className="text-right">Disk</TableHead>
									<TableHead className="text-right">Memory</TableHead>
									<TableHead className="text-right">Load</TableHead>
									<TableHead className="hidden text-right lg:table-cell">
										Logs
									</TableHead>
									<TableHead className="w-0" />
								</TableRow>
							</TableHeader>
							<TableBody>
								{!isCloud && !filtering && (
									<TableRow>
										{isAdmin && <TableCell />}
										{nameCell(
											"Dokploy host",
											hostRow,
											[
												"this machine",
												capacity(hostRow),
												hostRow?.uptime ? `up ${hostRow.uptime}` : null,
											]
												.filter(Boolean)
												.join(" · "),
											<>
												<Badge variant="secondary" className="text-[10px]">
													dokploy
												</Badge>
												<SharedCiBadge serverId="__local__" />
											</>,
										)}
										{liveCells(hostRow)}
										{logCell("local", "Dokploy host")}
										<TableCell>
											<div className="flex justify-end gap-0.5">
												<Slot>
													{permissions?.server.terminal && terminalLink}
												</Slot>
												<Slot />
												{(canManageAccess && !isCloud) ||
												permissions?.service.create ||
												isAdmin ? (
													<MoreMenu name="Dokploy host">
														{accessEntry("local", "Dokploy host")}
														{isAdmin && cleanupEntry(null, "Dokploy host")}
														{adoptEntry("local", true)}
													</MoreMenu>
												) : (
													<Slot />
												)}
											</div>
										</TableCell>
									</TableRow>
								)}
								{servers.map((server) => {
									const row = live.get(server.serverId);
									const info = meta.get(server.serverId);
									return (
										<TableRow
											key={server.serverId}
											data-state={
												selection.isSelected(server.serverId)
													? "selected"
													: undefined
											}
										>
											{isAdmin && (
												<TableCell className="w-8">
													<Checkbox
														disabled={isExternal(server)}
														checked={selection.isSelected(server.serverId)}
														onCheckedChange={(checked) =>
															selection.toggle(
																server.serverId,
																checked === true,
															)
														}
														aria-label={`Select ${server.name}`}
													/>
												</TableCell>
											)}
											{nameCell(
												server.name,
												row,
												<>
													<button
														type="button"
														className="font-mono hover:text-foreground"
														title="Copy address"
														onClick={() => {
															copy(server.ipAddress);
															toast.success("Address copied");
														}}
													>
														{server.username}@{server.ipAddress}:{server.port}
													</button>
													{capacity(row) ? ` · ${capacity(row)}` : ""}
													{isExternal(server)
														? " · no Docker, no deployments"
														: !server.sshKeyId
															? " · no SSH key"
															: ""}
												</>,
												isExternal(server) ? (
													<Badge
														variant="secondary"
														className="text-[10px]"
														title={server.description ?? undefined}
													>
														external hosting
													</Badge>
												) : (
													<>
														<Badge variant="secondary" className="text-[10px]">
															{ROLE_LABEL[server.serverType] ??
																server.serverType}
														</Badge>
														<SharedCiBadge serverId={server.serverId} />
														{server.reserved && <ReservedBadge />}
														<Badge
															variant="outline"
															className="text-[10px]"
															title={
																server.username === "root"
																	? "Dokploy logs in as root"
																	: `Dokploy logs in as ${server.username} and runs commands with sudo`
															}
														>
															{server.username === "root"
																? "root"
																: `${server.username} · sudo`}
														</Badge>
														{isCloud && server.serverStatus !== "active" && (
															<Badge
																variant="destructive"
																className="text-[10px]"
																title="Deactivated for an unpaid invoice. Pay it to reactivate the server."
															>
																{server.serverStatus}
															</Badge>
														)}
													</>
												),
												<ServerMetaLine
													health={
														row?.reachable && info?.health === "offline"
															? "online"
															: info?.health
													}
													healthMessage={info?.healthMessage}
													maintenance={info?.maintenance}
													hostKeyMismatch={info?.hostKeyMismatch}
													tags={info?.tags ?? []}
													serverId={server.serverId}
													name={server.name}
													connectPath={info?.connectPath}
													networks={networksOf.get(server.serverId)}
												/>,
											)}
											{liveCells(row)}
											{logCell(server.serverId, server.name)}
											<TableCell>
												<div className="flex justify-end gap-0.5">
													{serverActions(server)}
												</div>
											</TableCell>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					</div>
				)}
			</TooltipProvider>
			{!isPending && filtering && servers.length === 0 && (
				<EmptyState
					icon={Search}
					title="No servers match"
					description="Try another name, address, user or tag."
				/>
			)}
			{!isPending && allServers.length === 0 && (
				<EmptyState
					icon={ServerIcon}
					title="No remote servers yet"
					description="Add a server to deploy applications to it instead of the Dokploy host."
					action={permissions?.server.create ? <HandleServers /> : undefined}
				/>
			)}
		</PageContainer>
	);
};
