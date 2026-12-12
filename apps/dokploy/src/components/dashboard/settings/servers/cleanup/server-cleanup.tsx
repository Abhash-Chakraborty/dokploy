import { formatDistanceToNow } from "date-fns";
import {
	Boxes,
	Container,
	Database,
	Eraser,
	FileText,
	HardDrive,
	Layers,
	type LucideIcon,
	Package,
	PackageOpen,
	ScrollText,
	Trash2,
	Workflow,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState, StatTile, Tile } from "~/components/shared/layout";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { usageTone } from "../fleet-cells";

type Category =
	| "buildCache"
	| "images"
	| "containers"
	| "ciContainers"
	| "ciCaches"
	| "logs"
	| "platformImages"
	| "journal"
	| "packages";

const CATEGORY: Record<Category, { label: string; icon: LucideIcon }> = {
	buildCache: { label: "Build cache", icon: HardDrive },
	images: { label: "Unused images", icon: Layers },
	containers: { label: "Stopped containers", icon: Boxes },
	ciContainers: { label: "Finished CI containers", icon: Workflow },
	ciCaches: { label: "CI caches", icon: Database },
	logs: { label: "Old deployment logs", icon: FileText },
	platformImages: { label: "Old Dokploy and Traefik images", icon: Container },
	journal: { label: "System journal", icon: ScrollText },
	packages: { label: "Package caches", icon: Package },
};

const TRIGGER: Record<string, string> = {
	schedule: "Scheduled",
	pressure: "Disk pressure",
	manual: "By hand",
};

const THRESHOLDS = [70, 75, 80, 85, 90, 95];

const JOURNAL_SIZES = [100, 250, 500, 1000, 2000];

export const formatBytes = (bytes: number) => {
	if (!bytes) return "0 B";
	const units = ["B", "KB", "MB", "GB", "TB"];
	const exponent = Math.min(
		Math.floor(Math.log(bytes) / Math.log(1024)),
		units.length - 1,
	);
	const value = bytes / 1024 ** exponent;
	return `${value >= 10 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${units[exponent]}`;
};

type Run = RouterOutputs["cleanup"]["history"]["runs"][number];

const DiskChange = ({ run }: { run: Run }) =>
	run.diskBefore === null ? (
		<span className="text-muted-foreground">—</span>
	) : (
		<span className="tabular-nums">
			<span className={usageTone(run.diskBefore)}>{run.diskBefore}%</span>
			<span className="text-muted-foreground"> → </span>
			<span className={usageTone(run.diskAfter ?? run.diskBefore)}>
				{run.diskAfter ?? "?"}%
			</span>
		</span>
	);

const RunRow = ({ run }: { run: Run }) => {
	const parts = (Object.entries(run.freed) as [Category, number][]).filter(
		([, bytes]) => bytes > 0,
	);
	return (
		<li className="t-route flex flex-col gap-1.5 border-b border-border/50 py-2.5 last:border-b-0">
			<div className="flex flex-wrap items-center gap-2 text-sm">
				<Badge
					variant={run.trigger === "pressure" ? "orange" : "secondary"}
					className="text-[10px]"
				>
					{TRIGGER[run.trigger] ?? run.trigger}
				</Badge>
				<span className="font-medium tabular-nums">
					{formatBytes(run.freedBytes)} freed
				</span>
				<DiskChange run={run} />
				{run.status === "failed" && (
					<Badge variant="red" className="text-[10px]">
						failed
					</Badge>
				)}
				<span
					className="ml-auto text-xs text-muted-foreground"
					title={new Date(run.createdAt).toLocaleString()}
				>
					{formatDistanceToNow(new Date(run.createdAt), { addSuffix: true })}
				</span>
			</div>
			{parts.length > 0 && (
				<div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
					{parts.map(([category, bytes]) => (
						<span key={category} className="tabular-nums">
							{CATEGORY[category]?.label ?? category} {formatBytes(bytes)}
						</span>
					))}
				</div>
			)}
			{run.message && (
				<p className="line-clamp-2 font-mono text-xs text-muted-foreground">
					{run.message}
				</p>
			)}
		</li>
	);
};

const TIDY_NOTE: Partial<Record<Category, string>> = {
	platformImages:
		"Unused versions older than the running one. The running and previous versions stay for rollback.",
	journal: "Trimmed down to the size set in system tidy.",
	packages: "apt, apk or dnf download caches. Installed packages stay.",
};

const PreviewRow = ({
	category,
	count,
	bytes,
	note,
	muted,
}: {
	category: Category;
	count: number;
	bytes: number;
	note?: ReactNode;
	muted?: boolean;
}) => {
	const { label, icon: Icon } = CATEGORY[category];
	return (
		<li
			className={cn(
				"flex items-start gap-3 rounded-lg bg-muted/40 p-3 transition-opacity duration-150",
				muted && "opacity-60",
			)}
		>
			<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
				<Icon className="size-4" aria-hidden />
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<div className="flex flex-wrap items-baseline gap-2">
					<span className="text-sm font-medium">{label}</span>
					<span className="ml-auto text-xs text-muted-foreground tabular-nums">
						{category === "buildCache" ||
						category === "journal" ||
						category === "packages"
							? formatBytes(bytes)
							: `${count} · ${formatBytes(bytes)}`}
					</span>
				</div>
				{note && <span className="text-xs text-muted-foreground">{note}</span>}
			</div>
		</li>
	);
};

const PressureSettings = ({
	serverId,
	policy,
}: {
	serverId: string | null;
	policy: RouterOutputs["cleanup"]["history"]["policy"];
}) => {
	const utils = api.useUtils();
	const save = api.cleanup.setPolicy.useMutation({
		onSuccess: async () => {
			toast.success("Saved");
			await utils.cleanup.history.invalidate({ serverId });
		},
		onError: (error) => toast.error(error.message),
	});
	const update = (next: { enabled?: boolean; threshold?: number }) =>
		save.mutate({
			serverId,
			enabled: next.enabled ?? policy.enabled,
			threshold: next.threshold ?? policy.threshold,
		});
	return (
		<Tile
			span={5}
			title="Clean on disk pressure"
			description="Checks the disk every 10 minutes and cleans when it passes the threshold. Waits 30 minutes between runs."
		>
			<div className="flex items-center justify-between gap-3 rounded-lg bg-muted/40 p-3">
				<span className="flex flex-col gap-0.5">
					<span className="text-sm font-medium">Clean when the disk fills</span>
					<span className="text-xs text-muted-foreground">
						{policy.defaulted
							? policy.enabled
								? "On by default for build servers."
								: "Off by default. Turn it on to clean before deploys fail."
							: policy.enabled
								? "On."
								: "Off."}
					</span>
				</span>
				<Switch
					checked={policy.enabled}
					aria-label="Clean when the disk fills"
					disabled={save.isPending}
					onCheckedChange={(enabled) => update({ enabled })}
				/>
			</div>
			<div
				className={cn(
					"flex items-center justify-between gap-3 rounded-lg bg-muted/40 p-3 transition-opacity duration-150",
					!policy.enabled && "opacity-60",
				)}
			>
				<span className="flex flex-col gap-0.5">
					<span className="text-sm font-medium">Threshold</span>
					<span className="text-xs text-muted-foreground">
						{policy.enabled
							? "Cleans when the disk is this full."
							: "Used when cleaning on pressure is on."}
					</span>
				</span>
				<Select
					value={String(policy.threshold)}
					disabled={save.isPending}
					onValueChange={(value) => update({ threshold: Number(value) })}
				>
					<SelectTrigger className="w-24" aria-label="Disk threshold">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{[...new Set([...THRESHOLDS, policy.threshold])]
							.sort((a, b) => a - b)
							.map((value) => (
								<SelectItem key={value} value={String(value)}>
									{value}%
								</SelectItem>
							))}
					</SelectContent>
				</Select>
			</div>
			<p className="text-xs text-muted-foreground">
				If cleaning can't get under the line, channels with server threshold
				alerts get a "Disk almost full" message.
			</p>
		</Tile>
	);
};

const TidySettings = ({
	serverId,
	policy,
}: {
	serverId: string | null;
	policy: { enabled: boolean; journalSizeMb: number };
}) => {
	const utils = api.useUtils();
	const save = api.upkeep.setTidyPolicy.useMutation({
		onSuccess: async () => {
			toast.success("Saved");
			await utils.cleanup.preview.invalidate({ serverId });
		},
		onError: (error) => toast.error(error.message),
	});
	const update = (next: { enabled?: boolean; journalSizeMb?: number }) =>
		save.mutate({
			serverId,
			enabled: next.enabled ?? policy.enabled,
			journalSizeMb: next.journalSizeMb ?? policy.journalSizeMb,
		});
	return (
		<Tile
			span={5}
			title="System tidy"
			description="Part of every cleanup on this server once on: the journal, package caches and old Dokploy and Traefik images."
		>
			<div className="flex items-center justify-between gap-3 rounded-lg bg-muted/40 p-3">
				<span className="flex flex-col gap-0.5">
					<span className="text-sm font-medium">Tidy the system</span>
					<span className="text-xs text-muted-foreground">
						{policy.enabled
							? "On. Runs with the nightly, pressure and manual cleanups."
							: "Off. Only Docker leftovers are cleaned."}
					</span>
				</span>
				<Switch
					checked={policy.enabled}
					aria-label="Tidy the system"
					disabled={save.isPending}
					onCheckedChange={(enabled) => update({ enabled })}
				/>
			</div>
			<div
				className={cn(
					"flex items-center justify-between gap-3 rounded-lg bg-muted/40 p-3 transition-opacity duration-150",
					!policy.enabled && "opacity-60",
				)}
			>
				<span className="flex flex-col gap-0.5">
					<span className="text-sm font-medium">Journal size</span>
					<span className="text-xs text-muted-foreground">
						{policy.enabled
							? "Older journal entries go past this size."
							: "Used when system tidy is on."}
					</span>
				</span>
				<Select
					value={String(policy.journalSizeMb)}
					disabled={save.isPending}
					onValueChange={(value) => update({ journalSizeMb: Number(value) })}
				>
					<SelectTrigger className="w-28" aria-label="Journal size">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{[...new Set([...JOURNAL_SIZES, policy.journalSizeMb])]
							.sort((a, b) => a - b)
							.map((value) => (
								<SelectItem key={value} value={String(value)}>
									{value >= 1000 ? `${value / 1000} GB` : `${value} MB`}
								</SelectItem>
							))}
					</SelectContent>
				</Select>
			</div>
		</Tile>
	);
};

const OrphanVolumes = ({ serverId }: { serverId: string | null }) => {
	const utils = api.useUtils();
	const { data, isPending, error } = api.cleanup.orphanVolumes.useQuery(
		{ serverId },
		{ retry: false },
	);
	const remove = api.cleanup.removeVolume.useMutation({
		onSuccess: async (_, variables) => {
			toast.success(`Removed ${variables.name}`);
			await utils.cleanup.orphanVolumes.invalidate({ serverId });
		},
		onError: (err) => toast.error(err.message),
	});
	return (
		<Tile
			span={12}
			title="Volumes of deleted services"
			description="Volumes made for a service that no longer exists. Cleanup never removes these: one may hold the only copy of a database."
		>
			{isPending ? (
				<div className="flex flex-col gap-2">
					<Skeleton className="h-10" />
					<Skeleton className="h-10 opacity-70" />
				</div>
			) : error ? (
				<AlertBlock type="error">{error.message}</AlertBlock>
			) : data.length === 0 ? (
				<EmptyState
					icon={PackageOpen}
					title="No leftover volumes"
					description="Every Dokploy volume on this server belongs to a service that still exists."
				/>
			) : (
				<ul className="flex flex-col">
					{data.map((volume) => (
						<li
							key={volume.name}
							className="t-route group flex items-center gap-3 border-b border-border/50 py-2 last:border-b-0"
						>
							<Database className="size-4 shrink-0 text-muted-foreground" />
							<span className="flex min-w-0 flex-1 flex-col">
								<span className="truncate font-mono text-sm">
									{volume.name}
								</span>
								<span className="truncate text-xs text-muted-foreground">
									Made for {volume.owner}
								</span>
							</span>
							<DialogAction
								title={`Remove ${volume.name}?`}
								description="The volume and everything in it is deleted from this server. It can't be recovered. No container uses it right now."
								onClick={() => remove.mutate({ serverId, name: volume.name })}
							>
								<Button
									variant="ghost"
									size="sm"
									className="text-muted-foreground hover:text-destructive"
									isLoading={
										remove.isPending && remove.variables?.name === volume.name
									}
								>
									<Trash2 className="size-4" />
									Remove
								</Button>
							</DialogAction>
						</li>
					))}
				</ul>
			)}
		</Tile>
	);
};

const CleanupBody = ({ serverId }: { serverId: string | null }) => {
	const utils = api.useUtils();
	const history = api.cleanup.history.useQuery({ serverId });
	const preview = api.cleanup.preview.useQuery(
		{ serverId },
		{ retry: false, refetchOnWindowFocus: false },
	);
	const run = api.cleanup.run.useMutation({
		onSuccess: async (result) => {
			if (result.run) {
				toast.success(
					`Freed ${formatBytes(result.run.freedBytes)}, disk at ${result.run.diskAfter ?? "?"}%`,
				);
			}
			await Promise.all([
				utils.cleanup.history.invalidate({ serverId }),
				utils.cleanup.preview.invalidate({ serverId }),
				utils.cleanup.summary.invalidate(),
			]);
		},
		onError: (error) => toast.error(error.message),
	});

	const runs = history.data?.runs ?? [];
	const policy = history.data?.policy;
	const weekAgo = Date.now() - 7 * 24 * 60 * 60_000;
	const freedThisWeek = runs
		.filter((entry) => new Date(entry.createdAt).getTime() > weekAgo)
		.reduce((sum, entry) => sum + entry.freedBytes, 0);
	const last = runs[0];
	const disk = preview.data?.disk?.percent;
	const threshold = policy?.threshold ?? 85;
	const tidyOn = preview.data?.tidy.policy.enabled ?? false;
	const total = (preview.data?.items ?? [])
		.filter((item) => !item.onlyWhenFull || (disk ?? 0) >= threshold)
		.filter((item) => !item.tidy || tidyOn)
		.reduce((sum, item) => sum + item.bytes, 0);
	const value = (node: ReactNode, loading: boolean) =>
		loading ? <Skeleton className="my-1.5 h-5 w-16" /> : node;

	return (
		<Bento>
			<StatTile
				label="Disk used"
				value={value(
					<span className={disk !== undefined ? usageTone(disk) : undefined}>
						{disk ?? "—"}%
					</span>,
					preview.isPending,
				)}
				hint={policy ? `Cleans at ${policy.threshold}%` : undefined}
			/>
			<StatTile
				label="Freed this week"
				value={value(formatBytes(freedThisWeek), history.isPending)}
				hint={`${runs.length} recent run${runs.length === 1 ? "" : "s"}`}
			/>
			<StatTile
				label="Last cleanup"
				value={value(
					last
						? formatDistanceToNow(new Date(last.createdAt), {
								addSuffix: true,
							})
						: "Never",
					history.isPending,
				)}
				hint={last ? (TRIGGER[last.trigger] ?? last.trigger) : undefined}
			/>
			<StatTile
				label="On disk pressure"
				value={value(policy?.enabled ? "On" : "Off", history.isPending)}
				hint={policy?.defaulted ? "Default for this server type" : "Set here"}
			/>

			{preview.isPending ? (
				<TileSkeleton span={7} lines={5} />
			) : (
				<Tile
					span={7}
					title="Clean now"
					description="What a cleanup would remove right now. Nothing running is stopped."
					footer={
						<>
							<span className="text-sm text-muted-foreground tabular-nums">
								About {formatBytes(total)} to free
							</span>
							<Button
								variant="ghost"
								size="sm"
								className="ml-auto"
								onClick={() => preview.refetch()}
								isLoading={preview.isFetching}
							>
								Re-check
							</Button>
							<DialogAction
								type="default"
								title="Clean this server now?"
								description={`Removes build cache, unused images older than a day, finished CI containers and old deployment logs.${tidyOn ? " System tidy also trims the journal, clears package caches and removes old Dokploy and Traefik images." : ""} CI caches go too, oldest first, while the disk is over ${threshold}%. No other volumes are touched and nothing running is stopped.`}
								onClick={() => run.mutate({ serverId })}
							>
								<Button
									size="sm"
									isLoading={run.isPending}
									disabled={!!preview.error}
								>
									<Eraser className="size-4" />
									Clean now
								</Button>
							</DialogAction>
						</>
					}
				>
					{preview.error ? (
						<AlertBlock type="error">{preview.error.message}</AlertBlock>
					) : (
						<ul className="flex flex-col gap-2">
							{preview.data?.items.map((item) => (
								<PreviewRow
									key={item.category}
									category={item.category}
									count={item.count}
									bytes={item.bytes}
									muted={item.tidy && !preview.data?.tidy.policy.enabled}
									note={
										item.tidy
											? preview.data?.tidy.policy.enabled
												? TIDY_NOTE[item.category]
												: `${TIDY_NOTE[item.category]} Off: turn on system tidy to include it.`
											: item.onlyWhenFull
												? `Only while the disk is over ${threshold}%, least recently used first. Caches a running job holds stay.`
												: item.category === "images"
													? "Untagged, or older than a day, and not used by any container, running or stopped."
													: item.category === "logs"
														? "Log files no kept deployment points at."
														: undefined
									}
								/>
							))}
						</ul>
					)}
				</Tile>
			)}

			{policy ? (
				<PressureSettings serverId={serverId} policy={policy} />
			) : (
				<TileSkeleton span={5} lines={4} />
			)}

			{preview.data ? (
				<TidySettings serverId={serverId} policy={preview.data.tidy.policy} />
			) : (
				<TileSkeleton span={5} lines={4} />
			)}

			<Tile
				span={7}
				title="Recent cleanups"
				description="Every run, scheduled, on disk pressure or by hand, with what it freed."
			>
				{history.isPending ? (
					<div className="flex flex-col gap-2">
						<Skeleton className="h-12" />
						<Skeleton className="h-12 opacity-70" />
						<Skeleton className="h-12 opacity-40" />
					</div>
				) : runs.length === 0 ? (
					<EmptyState
						icon={Eraser}
						title="No cleanups recorded yet"
						description="Runs show up here once the nightly cleanup, a disk pressure check or Clean now has run."
						hints={[
							"Turn on cleaning on disk pressure",
							"Press Clean now to see what it frees",
						]}
					/>
				) : (
					<ul className="flex flex-col">
						{runs.map((entry) => (
							<RunRow key={entry.id} run={entry} />
						))}
					</ul>
				)}
			</Tile>

			<OrphanVolumes serverId={serverId} />
		</Bento>
	);
};

export const ServerCleanup = ({
	serverId,
	serverName,
	children,
}: {
	serverId: string | null;
	serverName: string;
	children: ReactNode;
}) => {
	const [open, setOpen] = useState(false);
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>{children}</DialogTrigger>
			<DialogContent
				className="max-h-[90vh] overflow-y-auto sm:max-w-5xl"
				onCloseAutoFocus={(event) => event.preventDefault()}
			>
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<Eraser className="size-5" /> Cleanup on {serverName}
					</DialogTitle>
					<DialogDescription>
						What cleanups freed, what would go now, and volumes left behind by
						deleted services.
					</DialogDescription>
				</DialogHeader>
				{open && <CleanupBody serverId={serverId} />}
			</DialogContent>
		</Dialog>
	);
};

export const CleanupSummaryTile = ({ className }: { className?: string }) => {
	const { data, isPending } = api.cleanup.summary.useQuery(undefined, {
		retry: false,
		refetchInterval: 60_000,
	});
	const figure = (label: string, node: ReactNode, hint?: ReactNode) => (
		<div className="flex min-w-0 flex-col gap-0.5">
			<span className="text-[13px] text-muted-foreground">{label}</span>
			<span className="text-lg leading-7 font-semibold tracking-tight tabular-nums">
				{isPending ? <Skeleton className="my-1 h-5 w-14" /> : node}
			</span>
			{hint && (
				<span className="truncate text-xs text-muted-foreground">{hint}</span>
			)}
		</div>
	);
	if (!isPending && !data) return null;
	return (
		<Tile
			span={12}
			className={className}
			title="Cleanup"
			description="Nightly cleanups, disk pressure runs and Clean now, over the last 7 days. Open a server's cleanup from its row."
		>
			<div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
				{figure(
					"Freed",
					formatBytes(data?.freedBytes ?? 0),
					`${data?.runs ?? 0} run${data?.runs === 1 ? "" : "s"}`,
				)}
				{figure(
					"On disk pressure",
					data?.pressureRuns ?? 0,
					"Runs started by a full disk",
				)}
				{figure(
					"Still over threshold",
					<span
						className={cn(
							(data?.stillFull ?? 0) > 0 && "text-red-600 dark:text-red-400",
						)}
					>
						{data?.stillFull ?? 0}
					</span>,
					(data?.stillFull ?? 0) > 0
						? "Remove leftover volumes or grow the disk"
						: "Every server got under its line",
				)}
				{figure(
					"Last run",
					data?.lastRunAt
						? formatDistanceToNow(new Date(data.lastRunAt), {
								addSuffix: true,
							})
						: "None yet",
					`${data?.servers ?? 0} server${data?.servers === 1 ? "" : "s"} watched`,
				)}
			</div>
		</Tile>
	);
};
