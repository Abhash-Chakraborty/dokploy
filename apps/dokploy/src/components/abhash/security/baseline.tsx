import { formatDistanceToNow } from "date-fns";
import {
	ChevronDown,
	Globe,
	KeyRound,
	ListChecks,
	Network,
	ShieldCheck,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	EmptyState,
	SettingRow,
	StatTile,
	Tile,
} from "~/components/shared/layout";
import { ScrollList } from "~/components/shared/scroll-list";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";

type Overview = RouterOutputs["baseline"]["overview"];
type Target = Overview["targets"][number];
type Piece = Overview["pieces"][number];
type StepStatus = NonNullable<Target["lastResult"]>["steps"][number]["status"];
type OpenPort = RouterOutputs["baseline"]["openPorts"][number];

const PIECE: Record<Piece, { label: string; detail: string }> = {
	firewall: {
		label: "Firewall",
		detail:
			"ufw denies incoming traffic except what the server needs, and published container ports are filtered over IPv4 and IPv6.",
	},
	ssh: {
		label: "SSH",
		detail:
			"Key login only, no root password, 3 tries, 30 seconds to sign in. Checked with sshd -t before it reloads.",
	},
	fail2ban: {
		label: "fail2ban",
		detail:
			"Bans an address for an hour after 5 failed SSH logins in 10 minutes. Dokploy's own address is never banned.",
	},
	updates: {
		label: "Security updates",
		detail:
			"unattended-upgrades or dnf-automatic install security updates daily. No reboots unless you set a window.",
	},
	sysctl: {
		label: "Kernel",
		detail:
			"SYN cookies, loose reverse path filtering, no ICMP redirects or source routing, martians logged.",
	},
};

const STEP: Record<
	StepStatus,
	{ label: string; variant: "green" | "blue" | "secondary" | "red" }
> = {
	applied: { label: "Applied", variant: "green" },
	unchanged: { label: "In place", variant: "blue" },
	skipped: { label: "Skipped", variant: "secondary" },
	failed: { label: "Failed", variant: "red" },
};

const STATUS: Record<
	Target["status"],
	{ label: string; variant: "green" | "yellow" | "red" | "secondary" | "blue" }
> = {
	applied: { label: "Protected", variant: "green" },
	partial: { label: "Partly applied", variant: "yellow" },
	failed: { label: "Failed", variant: "red" },
	applying: { label: "Applying", variant: "blue" },
	pending: { label: "Not applied yet", variant: "secondary" },
};

const ago = (value: string | Date) =>
	formatDistanceToNow(new Date(value), { addSuffix: true });

const queuedToast = (result: {
	jobId: string | null;
	approvalId: string | null;
}) => {
	if (result.approvalId) toast.success("Waiting for approval");
	else if (result.jobId) toast.success("Queued. Follow it under Jobs.");
	else
		toast.success(
			"Applying in the background. This page updates when it's done.",
		);
};

const useOverview = () => {
	const [busy, setBusy] = useState(false);
	const query = api.baseline.overview.useQuery(undefined, {
		refetchInterval: busy ? 5_000 : 30_000,
	});
	const applying = !!query.data?.targets.some((t) => t.status === "applying");
	useEffect(() => setBusy(applying), [applying]);
	return query;
};

const useInvalidate = () => {
	const utils = api.useUtils();
	return () =>
		Promise.all([
			utils.baseline.overview.invalidate(),
			utils.baseline.openPorts.invalidate(),
		]);
};

export const BaselineSection = () => (
	<>
		<BaselineStats />
		<BaselineServers />
		<OpenToInternet />
		<BaselineSettings />
		<RolloutReport />
	</>
);

const BaselineStats = () => {
	const { data } = useOverview();
	const { data: open } = api.baseline.openPorts.useQuery();
	if (!data)
		return (
			<>
				{[0, 1, 2, 3].map((i) => (
					<div
						key={i}
						className="col-span-1 flex flex-col gap-2 rounded-xl border border-border/60 px-4 py-3.5 @3xl/bento:col-span-3"
					>
						<Skeleton className="h-3 w-24" />
						<Skeleton className="h-7 w-12" />
					</div>
				))}
			</>
		);
	const active = data.targets.filter((t) => !t.optedOut);
	const protectedCount = active.filter((t) => t.status === "applied").length;
	const keptOpen = (open ?? []).filter((p) => p.scope === "any").length;
	const passwords = data.targets.filter(
		(t) => (t.lastResult?.passwordLogins ?? 0) > 0 && !t.passwordOff,
	);
	const lastDrift = data.targets
		.map((t) => t.lastDrift)
		.filter((d): d is NonNullable<typeof d> => !!d && d.changed.length > 0)
		.sort((a, b) => b.at.localeCompare(a.at))[0];
	return (
		<>
			<StatTile
				label="Servers protected"
				value={`${protectedCount} of ${active.length}`}
				hint={
					data.targets.length - active.length > 0
						? `${data.targets.length - active.length} opted out`
						: "Every piece of the baseline in place"
				}
			/>
			<StatTile
				label="Kept open to the internet"
				value={
					<span className={cn(keptOpen > 0 && "text-status-restarting")}>
						{open ? keptOpen : "–"}
					</span>
				}
				hint={
					keptOpen > 0
						? "In use before the baseline. Review below"
						: "Nothing extra"
				}
			/>
			<StatTile
				label="Password login still on"
				value={
					<span className={cn(passwords.length > 0 && "text-status-failed")}>
						{passwords.length}
					</span>
				}
				hint={
					passwords.length > 0
						? passwords.map((t) => t.name).join(", ")
						: "Key login only everywhere"
				}
			/>
			<StatTile
				label="Last drift"
				value={lastDrift ? ago(lastDrift.at) : "None"}
				hint={
					lastDrift
						? lastDrift.restored
							? "Restored on its own"
							: "Changed by hand"
						: "Checked every hour"
				}
			/>
		</>
	);
};

const BaselineServers = () => {
	const { data } = useOverview();
	const invalidate = useInvalidate();
	const apply = api.baseline.applyNow.useMutation({
		onSuccess: async (result) => {
			queuedToast(result);
			await invalidate();
		},
		onError: (error) => toast.error(error.message),
	});
	if (!data) return <TileSkeleton span={12} lines={5} />;
	const due = data.targets.filter((t) => !t.optedOut && !t.upToDate);
	return (
		<Tile
			span={12}
			title="Security baseline"
			description="Each server is locked down on its own: firewall, SSH key login, fail2ban, security updates and kernel settings. Anything in use the first time stays open."
			actions={
				due.length > 0 && (
					<DialogAction
						title={`Apply the baseline to ${due.length} server${due.length === 1 ? "" : "s"}?`}
						description="Ports that are open and in use stay open, and the firewall and SSH changes roll back on their own if Dokploy can't reach a server afterwards."
						type="default"
						onClick={() => apply.mutate({ targets: due.map((t) => t.target) })}
					>
						<Button variant="outline" isLoading={apply.isPending}>
							<ShieldCheck className="size-4" />
							Apply to {due.length} not yet done
						</Button>
					</DialogAction>
				)
			}
		>
			{data.targets.length === 0 ? (
				<EmptyState
					icon={ShieldCheck}
					title="No servers yet"
					description="Each server you add gets the baseline on its own, and so does the machine Dokploy runs on."
					hints={[
						"Add a server under Remote servers.",
						"Ports already in use stay open; you narrow them here afterwards.",
						"Opt a server out below if something else manages its firewall.",
					]}
				/>
			) : (
				<ul className="flex flex-col gap-2">
					{data.targets.map((target) => (
						<ServerRow
							key={target.target}
							target={target}
							databases={data.databases.filter(
								(d) => d.serverId === target.target,
							)}
							onApply={() => apply.mutate({ targets: [target.target] })}
							applying={apply.isPending}
						/>
					))}
				</ul>
			)}
		</Tile>
	);
};

const ServerRow = ({
	target,
	databases,
	onApply,
	applying,
}: {
	target: Target;
	databases: Overview["databases"];
	onApply: () => void;
	applying: boolean;
}) => {
	const [open, setOpen] = useState(false);
	const invalidate = useInvalidate();
	const setServer = api.baseline.setServer.useMutation({
		onSuccess: async () => {
			toast.success("Saved");
			await invalidate();
		},
		onError: (error) => toast.error(error.message),
	});
	const passwordOff = api.baseline.turnOffPasswordLogin.useMutation({
		onSuccess: async (result) => {
			queuedToast(result);
			await invalidate();
		},
		onError: (error) => toast.error(error.message),
	});
	const openDatabase = api.baseline.setDatabaseOpen.useMutation({
		onSuccess: async (result) => {
			queuedToast(result);
			await invalidate();
		},
		onError: (error) => toast.error(error.message),
	});
	const steps = target.lastResult?.steps ?? [];
	const stepFor = (piece: Piece) => steps.find((s) => s.piece === piece);
	const passwordsOn =
		(target.lastResult?.passwordLogins ?? 0) > 0 && !target.passwordOff;
	const status = target.optedOut
		? { label: "Opted out", variant: "secondary" as const }
		: STATUS[target.status];

	return (
		<li className="rounded-lg border border-border/60 transition-colors duration-100 hover:border-border">
			<div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
				<button
					type="button"
					onClick={() => setOpen(!open)}
					className="flex min-w-0 flex-1 basis-64 items-center gap-3 text-left"
					aria-expanded={open}
				>
					<Badge variant={status.variant} className="shrink-0">
						{status.label}
					</Badge>
					<span className="flex min-w-0 flex-col">
						<span className="truncate text-sm font-medium">
							{target.name}
							{target.address && (
								<span className="font-mono text-[13px] font-normal text-muted-foreground">
									{" "}
									{target.address}
								</span>
							)}
						</span>
						<span className="truncate text-[13px] text-muted-foreground">
							{target.optedOut
								? "Dokploy leaves this server's settings alone"
								: target.lastResult
									? `${steps.filter((s) => s.status === "applied" || s.status === "unchanged").length} of ${steps.length} pieces in place · ${ago(target.lastResult.at)}`
									: "Applied on the next start, or now"}
							{target.lastResult?.error && ` · ${target.lastResult.error}`}
						</span>
					</span>
					<ChevronDown
						className={cn(
							"ml-auto size-4 shrink-0 text-muted-foreground transition-transform duration-150",
							open && "rotate-180",
						)}
					/>
				</button>
				{passwordsOn && <Badge variant="orange">Password login on</Badge>}
				{target.lastDrift && target.lastDrift.changed.length > 0 && (
					<Badge variant="yellow">Changed by hand</Badge>
				)}
				{!target.optedOut && (
					<DialogAction
						title={`Apply the baseline to ${target.name}?`}
						description="Runs every piece that is on for this server. The firewall and SSH changes roll back on their own within two minutes if Dokploy can't reach it afterwards."
						type="default"
						onClick={onApply}
					>
						<Button
							variant="ghost"
							size="sm"
							disabled={applying || target.status === "applying"}
						>
							{target.lastResult ? "Apply again" : "Apply now"}
						</Button>
					</DialogAction>
				)}
			</div>
			{open && (
				<div className="flex flex-col gap-3 border-t border-border/60 px-3 py-3">
					<ul className="grid gap-2 @3xl/bento:grid-cols-2 @5xl/bento:grid-cols-3">
						{(Object.keys(PIECE) as Piece[]).map((piece) => {
							const step = stepFor(piece);
							const on = !target.disabledPieces.includes(piece);
							const id = `baseline-${target.target}-${piece}`;
							return (
								<li
									key={piece}
									className="flex flex-col gap-1 rounded-lg border border-border/60 px-3 py-2"
								>
									<div className="flex items-center justify-between gap-2">
										<label htmlFor={id} className="text-sm font-medium">
											{PIECE[piece].label}
										</label>
										<div className="flex items-center gap-2">
											{step && on && (
												<Badge variant={STEP[step.status].variant}>
													{STEP[step.status].label}
												</Badge>
											)}
											<Switch
												id={id}
												checked={on}
												disabled={target.optedOut || setServer.isPending}
												onCheckedChange={(next) =>
													setServer.mutate({
														target: target.target,
														disabledPieces: next
															? target.disabledPieces.filter((p) => p !== piece)
															: [...target.disabledPieces, piece],
													})
												}
											/>
										</div>
									</div>
									<p className="text-[13px] text-muted-foreground">
										{step && on && step.detail
											? step.detail
											: PIECE[piece].detail}
									</p>
								</li>
							);
						})}
					</ul>
					{passwordsOn && (
						<div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-border px-3 py-2.5">
							<KeyRound className="size-4 text-muted-foreground" aria-hidden />
							<p className="min-w-0 flex-1 text-[13px] text-muted-foreground">
								Someone signed in with a password in the last 30 days, so
								password login stays on here.
							</p>
							<DialogAction
								title="Turn off password login?"
								description={`Only SSH keys work on ${target.name} afterwards. Anyone who signs in with a password needs a key first. Dokploy checks it can still connect and rolls back if not.`}
								onClick={() => passwordOff.mutate({ target: target.target })}
							>
								<Button
									variant="outline"
									size="sm"
									isLoading={passwordOff.isPending}
								>
									Turn off password login
								</Button>
							</DialogAction>
						</div>
					)}
					{databases.length > 0 && (
						<div className="flex flex-col gap-1.5">
							<p className="text-sm font-medium">Published database ports</p>
							{databases.map((database) => {
								const isOpen = target.openDatabases.includes(database.appName);
								return (
									<div
										key={database.appName}
										className="flex flex-wrap items-center gap-2 text-[13px]"
									>
										<span className="min-w-0 flex-1 truncate">
											{database.name}
											<span className="font-mono text-muted-foreground">
												{" "}
												:{database.port}
											</span>
										</span>
										<span className="text-muted-foreground">
											{isOpen ? "Open to the internet" : "Mesh only"}
										</span>
										<DialogAction
											title={
												isOpen
													? `Keep ${database.name} to the mesh?`
													: `Open ${database.name} to the internet?`
											}
											description={
												isOpen
													? "Only servers and people on the mesh can reach this port afterwards."
													: "Anyone can try to connect to this database once it's open, so it only stays safe with a strong password and TLS. Use the mesh where you can."
											}
											type={isOpen ? "default" : "destructive"}
											onClick={() =>
												openDatabase.mutate({
													serverId: target.target,
													appName: database.appName,
													open: !isOpen,
												})
											}
										>
											<Button
												variant="ghost"
												size="sm"
												disabled={openDatabase.isPending}
											>
												{isOpen ? "Keep to the mesh" : "Open to the internet"}
											</Button>
										</DialogAction>
									</div>
								);
							})}
						</div>
					)}
					<div className="flex flex-col divide-y divide-border/60">
						<SettingRow
							htmlFor={`baseline-${target.target}-drift`}
							label="When something is changed by hand"
							description="Checked every hour."
							control={
								<Select
									value={target.driftAction}
									disabled={target.optedOut}
									onValueChange={(value) =>
										setServer.mutate({
											target: target.target,
											driftAction: value as "notify" | "restore",
										})
									}
								>
									<SelectTrigger
										id={`baseline-${target.target}-drift`}
										className="w-40"
									>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="notify">Tell me</SelectItem>
										<SelectItem value="restore">Put it back</SelectItem>
									</SelectContent>
								</Select>
							}
						/>
						<SettingRow
							htmlFor={`baseline-${target.target}-optout`}
							label="Leave this server alone"
							description="For a server whose firewall and SSH something else manages. Nothing already applied is undone."
							control={
								<Switch
									id={`baseline-${target.target}-optout`}
									checked={target.optedOut}
									disabled={setServer.isPending}
									onCheckedChange={(optedOut) =>
										setServer.mutate({ target: target.target, optedOut })
									}
								/>
							}
						/>
					</div>
				</div>
			)}
		</li>
	);
};

const OpenToInternet = () => {
	const { data: ports } = api.baseline.openPorts.useQuery(undefined, {
		refetchInterval: 30_000,
	});
	const { data: mesh } = api.mesh.list.useQuery();
	const invalidate = useInvalidate();
	const setPort = api.baseline.setPort.useMutation({
		onSuccess: async (result) => {
			queuedToast(result);
			await invalidate();
		},
		onError: (error) => toast.error(error.message),
	});
	const openDatabase = api.baseline.setDatabaseOpen.useMutation({
		onSuccess: async (result) => {
			queuedToast(result);
			await invalidate();
		},
		onError: (error) => toast.error(error.message),
	});
	const hasMesh = !!mesh?.providers.some((p) => p.active);
	const [query, setQuery] = useState("");
	const [scopeFilter, setScopeFilter] = useState<"all" | "any" | "mesh">("all");

	if (!ports) return <TileSkeleton span={7} lines={6} />;
	const needle = query.trim().toLowerCase();
	const shown = ports.filter(
		(port) =>
			(scopeFilter === "all" ||
				(scopeFilter === "any") === (port.scope === "any")) &&
			(!needle ||
				`${port.port}/${port.protocol} ${port.name ?? ""} ${port.process ?? ""}`
					.toLowerCase()
					.includes(needle)),
	);
	return (
		<Tile
			span={7}
			title="Open to the internet"
			description="Ports the baseline kept open because they were in use, and databases you opened on purpose. Narrow each one to the mesh or close it."
		>
			{ports.length === 0 ? (
				<EmptyState
					icon={Globe}
					title="Nothing extra is open"
					description="Only what each server needs is reachable: web traffic, SSH and the mesh. Kept ports show up here after the baseline first runs."
					hints={[
						"A port in use when the baseline runs stays open and is listed here.",
						"Narrow it to the mesh, or close it, with one click.",
						"Databases stay on the mesh unless you open them on the server above.",
					]}
				/>
			) : (
				<>
					{ports.length > 8 && (
						<div className="flex flex-wrap items-center gap-2 pb-3">
							<Input
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								placeholder="Filter by port, server or process"
								className="h-8 min-w-0 flex-1 basis-48"
								aria-label="Filter open ports"
							/>
							<Tabs
								value={scopeFilter}
								onValueChange={(value) =>
									setScopeFilter(value as typeof scopeFilter)
								}
							>
								<TabsList className="h-8">
									<TabsTrigger value="all" className="text-xs">
										All {ports.length}
									</TabsTrigger>
									<TabsTrigger value="any" className="text-xs">
										Anyone {ports.filter((port) => port.scope === "any").length}
									</TabsTrigger>
									<TabsTrigger value="mesh" className="text-xs">
										Mesh only{" "}
										{ports.filter((port) => port.scope !== "any").length}
									</TabsTrigger>
								</TabsList>
							</Tabs>
						</div>
					)}
					<ScrollList maxHeight="30rem" label="Open ports">
						<ul className="flex flex-col divide-y divide-border/60">
							{shown.length === 0 && (
								<li className="py-6 text-center text-sm text-muted-foreground">
									No open ports match “{query}”.
								</li>
							)}
							{shown.map((port) => (
								<PortRow
									key={`${port.target}-${port.protocol}-${port.port}-${port.kind}`}
									port={port}
									hasMesh={hasMesh}
									busy={setPort.isPending || openDatabase.isPending}
									onScope={(scope) =>
										setPort.mutate({
											target: port.target,
											protocol: port.protocol,
											port: port.port,
											scope,
										})
									}
									onCloseDatabase={() =>
										port.database &&
										openDatabase.mutate({
											serverId: port.target,
											appName: port.database,
											open: false,
										})
									}
								/>
							))}
						</ul>
					</ScrollList>
				</>
			)}
		</Tile>
	);
};

const PortRow = ({
	port,
	hasMesh,
	busy,
	onScope,
	onCloseDatabase,
}: {
	port: OpenPort;
	hasMesh: boolean;
	busy: boolean;
	onScope: (scope: "any" | "mesh" | "closed") => void;
	onCloseDatabase: () => void;
}) => (
	<li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 py-2.5 transition-colors duration-100 hover:bg-muted/20">
		<span className="w-20 shrink-0 font-mono text-sm tabular-nums">
			{port.port}/{port.protocol}
		</span>
		<span className="flex min-w-0 flex-1 basis-48 flex-col">
			<span className="truncate text-sm">
				{port.name}
				<span className="text-muted-foreground">
					{" "}
					· {port.process || "in use"}
				</span>
			</span>
			<span className="truncate text-[13px] text-muted-foreground">
				{port.kind === "database"
					? "Database opened on purpose"
					: `${port.chain === "docker" ? "Published by a container" : "Listening on the server"}${port.keptAt ? `, kept ${ago(port.keptAt)}` : ""}`}
			</span>
		</span>
		{port.scope === "mesh" ? (
			<Badge variant="blue">Mesh only</Badge>
		) : (
			<Badge variant="orange">Anyone</Badge>
		)}
		<div className="flex items-center gap-1">
			{port.kind === "database" ? (
				<DialogAction
					title={`Keep ${port.process} to the mesh?`}
					description={`Port ${port.port} on ${port.name} stops answering outside the mesh. Apps that connect from elsewhere lose access.`}
					onClick={onCloseDatabase}
				>
					<Button variant="ghost" size="sm" disabled={busy}>
						Keep to the mesh
					</Button>
				</DialogAction>
			) : (
				<>
					{port.scope === "any" ? (
						<DialogAction
							title={`Narrow ${port.port}/${port.protocol} to the mesh?`}
							description={`Only servers and people on the mesh can reach this port on ${port.name} afterwards. Anything that connects from the internet loses access.`}
							type="default"
							onClick={() => onScope("mesh")}
						>
							<Button
								variant="ghost"
								size="sm"
								disabled={busy || !hasMesh}
								title={
									hasMesh
										? undefined
										: "Set up a mesh under Secure network first"
								}
							>
								<Network className="size-3.5" />
								Mesh only
							</Button>
						</DialogAction>
					) : (
						<DialogAction
							title={`Open ${port.port}/${port.protocol} to everyone again?`}
							description={`Anyone on the internet can reach this port on ${port.name} again.`}
							onClick={() => onScope("any")}
						>
							<Button variant="ghost" size="sm" disabled={busy}>
								Open again
							</Button>
						</DialogAction>
					)}
					<DialogAction
						title={`Close ${port.port}/${port.protocol}?`}
						description={`Nothing outside ${port.name} can reach this port afterwards, ${port.chain === "docker" ? "though the container keeps running" : "though the program keeps running"}. To open it again, add a rule for it on the firewall page.`}
						onClick={() => onScope("closed")}
					>
						<Button variant="ghost" size="sm" disabled={busy}>
							Close
						</Button>
					</DialogAction>
				</>
			)}
		</div>
	</li>
);

const BaselineSettings = () => {
	const { data } = useOverview();
	const utils = api.useUtils();
	const save = api.baseline.saveSettings.useMutation({
		onSuccess: async () => {
			toast.success("Saved");
			await utils.baseline.overview.invalidate();
		},
		onError: (error) => toast.error(error.message),
	});
	if (!data) return <TileSkeleton span={5} lines={4} />;
	const { settings } = data;
	return (
		<Tile
			span={5}
			title="Baseline settings"
			description="For every server in this organization. Turn pieces off per server above."
		>
			<div className="flex flex-col divide-y divide-border/60">
				<SettingRow
					htmlFor="baseline-auto"
					label="Apply the security baseline automatically"
					description="New servers, and every server after Dokploy updates to a newer baseline. Ports in use stay open."
					control={
						<Switch
							id="baseline-auto"
							checked={settings.auto}
							disabled={save.isPending}
							onCheckedChange={(auto) => save.mutate({ ...settings, auto })}
						/>
					}
				/>
				<SettingRow
					htmlFor="baseline-reboot"
					label="Reboot after updates"
					description="Some security updates only take effect after a reboot. Off means you reboot by hand."
					control={
						<Select
							value={settings.rebootWindow ?? "off"}
							onValueChange={(value) =>
								save.mutate({
									...settings,
									rebootWindow: value === "off" ? null : value,
								})
							}
						>
							<SelectTrigger id="baseline-reboot" className="w-32">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="off">Never</SelectItem>
								{["02:00", "03:00", "04:00", "05:00"].map((time) => (
									<SelectItem key={time} value={time}>
										At {time}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					}
				/>
			</div>
			<p className="text-[13px] text-muted-foreground">
				Baseline version {data.version}. The rollout report and drift alerts go
				to every notification channel, and to webhooks subscribed to
				security.baseline and security.drift.
			</p>
		</Tile>
	);
};

const RolloutReport = () => {
	const { data } = useOverview();
	if (!data) return <TileSkeleton span={12} lines={4} />;
	const report = data.report;
	return (
		<Tile
			span={12}
			title="Last rollout"
			description={
				report
					? `What the baseline did on each server ${ago(report.at)}.`
					: "What the baseline did on each server after the last update."
			}
		>
			{!report ? (
				<EmptyState
					icon={ListChecks}
					title="No rollout yet"
					description="When Dokploy starts with a newer baseline, it applies it one server at a time, the host last, and writes the result here."
					hints={[
						"What changed on each server.",
						"What was kept open, and why.",
						"Anything skipped, with the reason.",
					]}
				/>
			) : (
				<ul className="flex flex-col divide-y divide-border/60">
					{report.entries.map((entry) => (
						<li
							key={entry.target}
							className="flex min-w-0 flex-col gap-1.5 py-2.5"
						>
							<div className="flex flex-wrap items-center gap-2">
								<Badge
									variant={
										entry.status === "applied"
											? "green"
											: entry.status === "partial"
												? "yellow"
												: entry.status === "skipped"
													? "secondary"
													: "red"
									}
								>
									{entry.status === "applied"
										? "Applied"
										: entry.status === "partial"
											? "Partly applied"
											: entry.status === "skipped"
												? "Skipped"
												: "Failed"}
								</Badge>
								<span className="text-sm font-medium">{entry.name}</span>
								{entry.passwordLogins > 0 && (
									<span className="text-[13px] text-muted-foreground">
										Password login kept on
									</span>
								)}
							</div>
							{entry.reason && (
								<p className="text-[13px] text-muted-foreground">
									{entry.reason}
								</p>
							)}
							{entry.steps.length > 0 && (
								<p className="text-[13px] text-muted-foreground">
									{entry.steps
										.map(
											(step) =>
												`${PIECE[step.piece].label}: ${STEP[step.status].label.toLowerCase()}`,
										)
										.join(" · ")}
								</p>
							)}
							{entry.kept.length > 0 && (
								<p className="text-[13px] text-muted-foreground">
									Kept open because they were in use:{" "}
									<span className="font-mono">
										{entry.kept
											.map(
												(port) =>
													`${port.port}/${port.protocol}${port.process ? ` (${port.process})` : ""}`,
											)
											.join(", ")}
									</span>
								</p>
							)}
						</li>
					))}
				</ul>
			)}
		</Tile>
	);
};
