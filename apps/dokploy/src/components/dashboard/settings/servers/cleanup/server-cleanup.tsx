import { formatDistanceToNow } from "date-fns";
import {
	Archive,
	Boxes,
	CheckCircle2,
	CircleDashed,
	Container,
	Database,
	Eraser,
	FileText,
	HardDrive,
	Layers,
	Loader2,
	Logs,
	type LucideIcon,
	MinusCircle,
	Package,
	PackageOpen,
	ScrollText,
	Trash2,
	Workflow,
	XCircle,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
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
import { Input } from "~/components/ui/input";
import { Progress } from "~/components/ui/progress";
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
	| "containerLogs"
	| "journal"
	| "packages"
	| "volumes";

const CATEGORY: Record<Category, { label: string; icon: LucideIcon }> = {
	buildCache: { label: "Build cache", icon: HardDrive },
	images: { label: "Unused images", icon: Layers },
	containers: { label: "Stopped containers", icon: Boxes },
	ciContainers: { label: "Finished CI containers", icon: Workflow },
	ciCaches: { label: "CI caches", icon: Database },
	logs: { label: "Old deployment logs", icon: FileText },
	platformImages: { label: "Old Dokploy and Traefik images", icon: Container },
	containerLogs: { label: "Container logs", icon: Logs },
	journal: { label: "System journal", icon: ScrollText },
	packages: { label: "Package caches", icon: Package },
	volumes: { label: "Unused anonymous volumes", icon: Archive },
};

const TRIGGER: Record<string, string> = {
	schedule: "Scheduled",
	pressure: "Disk pressure",
	manual: "By hand",
};

const THRESHOLDS = [70, 75, 80, 85, 90, 95];

const JOURNAL_SIZES = [100, 250, 500, 1000, 2000];

const JOURNAL_DAYS = [0, 7, 14, 30, 90];

const IMAGE_AGES = [24, 72, 168, 336, 720];

const CACHE_AGES = [24, 72, 168, 336, 720];

const CACHE_CAPS = [0, 5, 10, 20, 50, 100];

const hoursLabel = (hours: number) =>
	hours % 24 === 0
		? `${hours / 24} day${hours === 24 ? "" : "s"}`
		: `${hours} h`;

const LOG_CAPS = [0, 20, 50, 100, 200, 500, 1000];

const sizeLabel = (mb: number) => (mb >= 1000 ? `${mb / 1000} GB` : `${mb} MB`);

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
	containerLogs:
		"Logs over the cap keep their newest half. Older rotated files go first.",
	journal: "Trimmed down to the size set in system tidy.",
	packages: "apt, apk or dnf download caches. Installed packages stay.",
};

const PreviewRow = ({
	category,
	count,
	bytes,
	note,
	muted,
	remove,
	keep,
}: {
	category: Category;
	count: number;
	bytes: number;
	note?: ReactNode;
	muted?: boolean;
	remove?: string[];
	keep?: string[];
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
						category === "containerLogs" ||
						category === "journal" ||
						category === "packages"
							? formatBytes(bytes)
							: `${count} · ${formatBytes(bytes)}`}
					</span>
				</div>
				{note && <span className="text-xs text-muted-foreground">{note}</span>}
				{!muted && !!remove?.length && (
					<NameList label="Removes" names={remove} />
				)}
				{!!keep?.length && <NameList label="Keeps" names={keep} />}
			</div>
		</li>
	);
};

const NameList = ({ label, names }: { label: string; names: string[] }) => (
	<details className="text-xs text-muted-foreground">
		<summary className="cursor-pointer select-none">
			{label} {names.length}
		</summary>
		<ul className="mt-1 flex flex-wrap gap-1">
			{names.map((name) => (
				<li key={name}>
					<code className="rounded bg-muted px-1.5 py-0.5 font-mono">
						{name}
					</code>
				</li>
			))}
		</ul>
	</details>
);

type Steps = RouterOutputs["cleanup"]["preview"]["steps"];

const SettingRow = ({
	title,
	hint,
	muted,
	children,
}: {
	title: string;
	hint: ReactNode;
	muted?: boolean;
	children: ReactNode;
}) => (
	<div
		className={cn(
			"flex items-center justify-between gap-3 rounded-lg bg-muted/40 p-3 transition-opacity duration-150",
			muted && "opacity-60",
		)}
	>
		<span className="flex flex-col gap-0.5">
			<span className="text-sm font-medium">{title}</span>
			<span className="text-xs text-muted-foreground">{hint}</span>
		</span>
		<div className="flex shrink-0 items-center gap-2">{children}</div>
	</div>
);

const ChoiceSelect = ({
	label,
	value,
	options,
	format,
	disabled,
	onChange,
}: {
	label: string;
	value: number;
	options: number[];
	format: (value: number) => string;
	disabled?: boolean;
	onChange: (value: number) => void;
}) => (
	<Select
		value={String(value)}
		disabled={disabled}
		onValueChange={(next) => onChange(Number(next))}
	>
		<SelectTrigger className="w-28" aria-label={label}>
			<SelectValue />
		</SelectTrigger>
		<SelectContent>
			{[...new Set([...options, value])]
				.sort((a, b) => a - b)
				.map((option) => (
					<SelectItem key={option} value={String(option)}>
						{format(option)}
					</SelectItem>
				))}
		</SelectContent>
	</Select>
);

const CleanupSteps = ({
	serverId,
	steps,
}: {
	serverId: string | null;
	steps: Steps;
}) => {
	const utils = api.useUtils();
	const [patterns, setPatterns] = useState(steps.protect.join(", "));
	useEffect(() => setPatterns(steps.protect.join(", ")), [steps.protect]);
	const save = api.cleanup.setSteps.useMutation({
		onSuccess: async () => {
			toast.success("Saved");
			await utils.cleanup.preview.invalidate({ serverId });
		},
		onError: (error) => toast.error(error.message),
	});
	const update = (next: Partial<Steps>) =>
		save.mutate({ serverId, ...steps, ...next });
	const parsed = patterns
		.split(/[\s,]+/)
		.map((p) => p.trim())
		.filter(Boolean);
	const patternsChanged = parsed.join(",") !== steps.protect.join(",");
	return (
		<Tile
			span={7}
			title="Cleanup steps"
			description="What the nightly cleanup, the one on disk pressure and Clean now may remove on this server. Docker refuses to remove an image or volume a container uses, stopped ones included."
		>
			<SettingRow
				title="Stopped containers"
				hint={
					steps.containers
						? "Removed one by one. Protected names, the dokploy.keep=true label and Traefik stay."
						: "Off. Stopped containers stay, for example rollback copies."
				}
			>
				<Switch
					checked={steps.containers}
					aria-label="Remove stopped containers"
					disabled={save.isPending}
					onCheckedChange={(containers) => update({ containers })}
				/>
			</SettingRow>
			<div className="flex flex-col gap-2 rounded-lg bg-muted/40 p-3">
				<span className="flex flex-col gap-0.5">
					<span className="text-sm font-medium">Protected containers</span>
					<span className="text-xs text-muted-foreground">
						Names never removed, with * and ? as wildcards. Also any container
						labelled dokploy.keep=true.
					</span>
				</span>
				<div className="flex gap-2">
					<Input
						value={patterns}
						aria-label="Protected container names"
						placeholder="rollback-keep-*, *-prev-*"
						onChange={(event) => setPatterns(event.target.value)}
					/>
					<Button
						size="sm"
						variant="secondary"
						disabled={!patternsChanged}
						isLoading={save.isPending}
						onClick={() => update({ protect: parsed })}
					>
						Save
					</Button>
				</div>
			</div>
			<SettingRow
				title="Images"
				hint={
					steps.images === "off"
						? "Off. Every image stays."
						: steps.images === "dangling"
							? "Untagged layers only. Tagged images stay."
							: `Untagged, and tagged ones no container or service uses after ${hoursLabel(steps.imageAgeHours)}.`
				}
			>
				{steps.images === "unused" && (
					<ChoiceSelect
						label="Unused image age"
						value={steps.imageAgeHours}
						options={IMAGE_AGES}
						format={hoursLabel}
						disabled={save.isPending}
						onChange={(imageAgeHours) => update({ imageAgeHours })}
					/>
				)}
				<Select
					value={steps.images}
					disabled={save.isPending}
					onValueChange={(images) =>
						update({ images: images as Steps["images"] })
					}
				>
					<SelectTrigger className="w-32" aria-label="Images">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="off">Off</SelectItem>
						<SelectItem value="dangling">Untagged only</SelectItem>
						<SelectItem value="unused">Unused</SelectItem>
					</SelectContent>
				</Select>
			</SettingRow>
			<SettingRow
				title="Build cache"
				hint={
					steps.buildCache
						? `Nightly: older than ${hoursLabel(steps.buildCacheAgeHours)}, then down to ${steps.buildCacheGb === 0 ? "nothing" : `${steps.buildCacheGb} GB`}. On disk pressure and Clean now it all goes.`
						: "Off. Builds stay fast, the disk fills."
				}
			>
				<Switch
					checked={steps.buildCache}
					aria-label="Trim build cache"
					disabled={save.isPending}
					onCheckedChange={(buildCache) => update({ buildCache })}
				/>
			</SettingRow>
			{steps.buildCache && (
				<SettingRow title="Build cache limits" hint="Age, then size cap.">
					<ChoiceSelect
						label="Build cache age"
						value={steps.buildCacheAgeHours}
						options={CACHE_AGES}
						format={hoursLabel}
						disabled={save.isPending}
						onChange={(buildCacheAgeHours) => update({ buildCacheAgeHours })}
					/>
					<ChoiceSelect
						label="Build cache size cap"
						value={steps.buildCacheGb}
						options={CACHE_CAPS}
						format={(gb) => (gb === 0 ? "None kept" : `${gb} GB`)}
						disabled={save.isPending}
						onChange={(buildCacheGb) => update({ buildCacheGb })}
					/>
				</SettingRow>
			)}
			<SettingRow
				title="Unused anonymous volumes"
				hint="Volumes Docker named itself that no container uses. Named volumes are never removed here; see Orphan volumes."
			>
				<Switch
					checked={steps.volumes}
					aria-label="Remove unused anonymous volumes"
					disabled={save.isPending}
					onCheckedChange={(volumes) => update({ volumes })}
				/>
			</SettingRow>
			{steps.volumes && (
				<AlertBlock type="warning">
					Data in a removed volume is gone for good. A stopped container still
					holds its volumes, but a container someone removed by hand does not.
				</AlertBlock>
			)}
		</Tile>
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

const CAP_RESULT: Record<string, { ok: boolean; text: string }> = {
	already: {
		ok: true,
		text: "Docker already has log settings here. Left as they are.",
	},
	invalid: {
		ok: false,
		text: "/etc/docker/daemon.json is not valid JSON. Nothing changed.",
	},
	nojq: {
		ok: false,
		text: "jq is not installed, so daemon.json was not changed.",
	},
	failed: { ok: false, text: "Could not write /etc/docker/daemon.json." },
};

const ContainerLogCap = ({
	serverId,
	tidy,
}: {
	serverId: string | null;
	tidy: RouterOutputs["cleanup"]["preview"]["tidy"];
}) => {
	const utils = api.useUtils();
	const cap = api.upkeep.capContainerLogs.useMutation({
		onSuccess: async (result) => {
			if (result.state === "added") {
				toast.success(
					`Capped at ${result.limits.maxSizeMb} MB x ${result.limits.maxFiles} files`,
					{
						description:
							"Applies to containers created after Docker's next restart. Tidy trims the ones running now.",
					},
				);
			} else {
				const outcome = CAP_RESULT[result.state] ?? CAP_RESULT.failed;
				if (outcome?.ok) toast.info(outcome.text);
				else toast.error(outcome?.text);
			}
			await utils.cleanup.preview.invalidate({ serverId });
		},
		onError: (error) => toast.error(error.message),
	});
	const daemon = tidy.daemonLogs;
	return (
		<div className="flex items-center justify-between gap-3 rounded-lg bg-muted/40 p-3">
			<span className="flex flex-col gap-0.5">
				<span className="text-sm font-medium">Cap new containers</span>
				<span className="text-xs text-muted-foreground">
					{daemon === "capped"
						? "Docker caps new container logs here."
						: daemon === "custom"
							? "Docker has its own log settings here."
							: "Adds a size cap to daemon.json. Docker is not restarted."}
				</span>
			</span>
			{daemon !== "capped" && daemon !== "custom" && (
				<DialogAction
					type="default"
					title="Cap container logs?"
					description="Adds a log size cap to /etc/docker/daemon.json. Docker is not restarted, so it applies to containers created after its next restart. Tidy trims the logs of containers running now."
					onClick={() => cap.mutate({ serverId })}
				>
					<Button variant="outline" size="sm" isLoading={cap.isPending}>
						Cap
					</Button>
				</DialogAction>
			)}
		</div>
	);
};

const TidySettings = ({
	serverId,
	tidy,
}: {
	serverId: string | null;
	tidy: RouterOutputs["cleanup"]["preview"]["tidy"];
}) => {
	const { policy } = tidy;
	const utils = api.useUtils();
	const save = api.upkeep.setTidyPolicy.useMutation({
		onSuccess: async () => {
			toast.success("Saved");
			await utils.cleanup.preview.invalidate({ serverId });
		},
		onError: (error) => toast.error(error.message),
	});
	const update = (next: Partial<typeof policy>) =>
		save.mutate({
			serverId,
			enabled: next.enabled ?? policy.enabled,
			journalSizeMb: next.journalSizeMb ?? policy.journalSizeMb,
			journalDays: next.journalDays ?? policy.journalDays,
			containerLogMaxMb: next.containerLogMaxMb ?? policy.containerLogMaxMb,
			platformImages: next.platformImages ?? policy.platformImages,
			journal: next.journal ?? policy.journal,
			packages: next.packages ?? policy.packages,
		});
	return (
		<Tile
			span={5}
			title="System tidy"
			description="Part of every cleanup on this server once on: the journal, package caches, container logs and old Dokploy and Traefik images."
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
			<SettingRow
				title="Old Dokploy and Traefik images"
				hint="The running and previous versions stay for rollback."
				muted={!policy.enabled}
			>
				<Switch
					checked={policy.platformImages}
					aria-label="Remove old Dokploy and Traefik images"
					disabled={save.isPending}
					onCheckedChange={(platformImages) => update({ platformImages })}
				/>
			</SettingRow>
			<SettingRow
				title="Package caches"
				hint="apt, apk or dnf downloads. Installed packages stay."
				muted={!policy.enabled}
			>
				<Switch
					checked={policy.packages}
					aria-label="Clear package caches"
					disabled={save.isPending}
					onCheckedChange={(packages) => update({ packages })}
				/>
			</SettingRow>
			<SettingRow
				title="System journal"
				hint={
					policy.journal
						? policy.journalDays > 0
							? `Entries older than ${policy.journalDays} days go, and the rest is kept under the size below.`
							: "Kept under the size below."
						: "Off. The journal is left alone."
				}
				muted={!policy.enabled}
			>
				{policy.journal && (
					<ChoiceSelect
						label="Journal age"
						value={policy.journalDays}
						options={JOURNAL_DAYS}
						format={(days) => (days === 0 ? "Any age" : `${days} days`)}
						disabled={save.isPending}
						onChange={(journalDays) => update({ journalDays })}
					/>
				)}
				<Switch
					checked={policy.journal}
					aria-label="Trim the system journal"
					disabled={save.isPending}
					onCheckedChange={(journal) => update({ journal })}
				/>
			</SettingRow>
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
									{sizeLabel(value)}
								</SelectItem>
							))}
					</SelectContent>
				</Select>
			</div>
			<div
				className={cn(
					"flex items-center justify-between gap-3 rounded-lg bg-muted/40 p-3 transition-opacity duration-150",
					(!policy.enabled || policy.containerLogMaxMb === 0) && "opacity-60",
				)}
			>
				<span className="flex flex-col gap-0.5">
					<span className="text-sm font-medium">Container log cap</span>
					<span className="text-xs text-muted-foreground tabular-nums">
						{`${formatBytes(tidy.containerLogBytes)} now`}
						{policy.containerLogMaxMb > 0 &&
							`, a trim frees ${formatBytes(tidy.containerLogFreeBytes)}`}
						.
					</span>
				</span>
				<Select
					value={String(policy.containerLogMaxMb)}
					disabled={save.isPending}
					onValueChange={(value) =>
						update({ containerLogMaxMb: Number(value) })
					}
				>
					<SelectTrigger className="w-28" aria-label="Container log cap">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{[...new Set([...LOG_CAPS, policy.containerLogMaxMb])]
							.sort((a, b) => a - b)
							.map((value) => (
								<SelectItem key={value} value={String(value)}>
									{value === 0 ? "Off" : sizeLabel(value)}
								</SelectItem>
							))}
					</SelectContent>
				</Select>
			</div>
			<ContainerLogCap serverId={serverId} tidy={tidy} />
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

type CurrentRun = NonNullable<RouterOutputs["cleanup"]["current"]>;
type Step = CurrentRun["progress"]["steps"][number];

const ACTIVE = new Set(["queued", "running"]);
/** A finished run stays on screen this long, so its errors can be read. */
const RECENT_MS = 60 * 60_000;

const STEP_ICON: Record<Step["status"], ReactNode> = {
	waiting: <CircleDashed className="size-4 text-muted-foreground" />,
	running: <Loader2 className="size-4 animate-spin text-blue-500" />,
	done: <CheckCircle2 className="size-4 text-green-500" />,
	failed: <XCircle className="size-4 text-red-500" />,
	skipped: <MinusCircle className="size-4 text-muted-foreground" />,
};

const formatDuration = (ms: number) => {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
};

const stepTime = (step: Step, now: number) => {
	if (!step.startedAt) return null;
	const end = step.finishedAt ? new Date(step.finishedAt).getTime() : now;
	return formatDuration(end - new Date(step.startedAt).getTime());
};

/** Re-renders every second while a run is going, for the running clocks. */
const useNow = (ticking: boolean) => {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!ticking) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [ticking]);
	return now;
};

const runHeadline = (run: CurrentRun, active: boolean) => {
	const { steps } = run.progress;
	if (run.status === "queued") return "Waiting to start";
	if (active) {
		const index = steps.findIndex((step) => step.status === "running");
		const step = steps[index];
		return step
			? `Step ${index + 1} of ${steps.length}: ${CATEGORY[step.category]?.label ?? step.category}`
			: "Measuring the disk";
	}
	if (run.status === "interrupted") return "Stopped by a restart";
	if (run.status === "cancelled") return "Cancelled";
	if (run.status === "failed") return "Cleanup failed";
	return steps.some((step) => step.status === "failed")
		? "Finished with errors"
		: "Finished";
};

const CleanupProgressTile = ({
	run,
	active,
	onHide,
}: {
	run: CurrentRun;
	active: boolean;
	onHide: () => void;
}) => {
	const now = useNow(active);
	const { progress } = run;
	const over = progress.steps.filter(
		(step) => step.status !== "waiting" && step.status !== "running",
	).length;
	const percent = progress.finished
		? 100
		: Math.round((over / Math.max(progress.steps.length, 1)) * 100);
	const failedSteps = progress.steps.filter(
		(step) => step.status === "failed",
	).length;
	const started = run.startedAt ?? run.createdAt;
	const elapsed = formatDuration(
		(run.finishedAt ? new Date(run.finishedAt).getTime() : now) -
			new Date(started).getTime(),
	);
	// A failure outside any step, e.g. SSH refused, has no step to show on.
	const runError =
		progress.error ??
		(run.status === "failed" && failedSteps === 0 ? run.error : null);

	return (
		<Tile
			span={12}
			title="Clean now: progress"
			description={
				active
					? "You can close this window. The cleanup keeps running and shows here when you come back."
					: `Started ${formatDistanceToNow(new Date(started), { addSuffix: true })}, took ${elapsed}.`
			}
			actions={
				!active && (
					<Button variant="ghost" size="sm" onClick={onHide}>
						Hide
					</Button>
				)
			}
		>
			<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
				<span className="font-medium">{runHeadline(run, active)}</span>
				<span className="text-muted-foreground tabular-nums">
					{formatBytes(progress.freedBytes)} freed
				</span>
				{progress.diskBefore !== null && (
					<span className="tabular-nums">
						<span className={usageTone(progress.diskBefore)}>
							{progress.diskBefore}%
						</span>
						<span className="text-muted-foreground"> → </span>
						<span className={usageTone(progress.diskNow ?? 0)}>
							{progress.diskNow ?? "?"}%
						</span>
					</span>
				)}
				{active && (
					<span className="ml-auto text-xs text-muted-foreground tabular-nums">
						{elapsed}
					</span>
				)}
			</div>
			<Progress value={percent} className="h-1.5" />
			{runError && <AlertBlock type="error">{runError}</AlertBlock>}
			{run.status === "interrupted" && (
				<AlertBlock type="warning">
					Dokploy restarted during this cleanup. Skipped steps did not run.
					Press Clean now to run them.
				</AlertBlock>
			)}
			<ul className="grid gap-x-6 sm:grid-cols-2">
				{progress.steps.map((step) => {
					const time = stepTime(step, now);
					return (
						<li
							key={step.category}
							className="flex flex-col gap-0.5 border-b border-border/50 py-2"
						>
							<div className="flex items-center gap-2 text-sm">
								{STEP_ICON[step.status]}
								<span
									className={cn(
										"truncate",
										(step.status === "waiting" || step.status === "skipped") &&
											"text-muted-foreground",
									)}
								>
									{CATEGORY[step.category]?.label ?? step.category}
								</span>
								<span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
									{step.status === "done" || step.status === "failed"
										? `${formatBytes(step.freedBytes)}${time ? ` · ${time}` : ""}`
										: step.status === "running"
											? time
											: step.status === "skipped"
												? "Skipped"
												: "Waiting"}
								</span>
							</div>
							{step.message && step.status === "failed" && (
								<p className="pl-6 font-mono text-xs break-words text-red-600 dark:text-red-400">
									{step.message}
								</p>
							)}
							{step.message && step.status === "skipped" && (
								<p className="pl-6 text-xs text-muted-foreground">
									{step.message}
								</p>
							)}
						</li>
					);
				})}
			</ul>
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
	const current = api.cleanup.current.useQuery(
		{ serverId },
		{
			retry: false,
			refetchInterval: (query) =>
				query.state.data && ACTIVE.has(query.state.data.status) ? 2_000 : false,
		},
	);
	const [hidden, setHidden] = useState<string | null>(null);
	const live = current.data;
	const active = !!live && ACTIVE.has(live.status);
	const showProgress =
		!!live &&
		hidden !== live.jobId &&
		(active ||
			(!!live.finishedAt &&
				Date.now() - new Date(live.finishedAt).getTime() < RECENT_MS));

	// When a run this window watched ends, refresh what it changed.
	const watched = useRef<string | null>(null);
	useEffect(() => {
		if (!live) return;
		if (active) {
			watched.current = live.jobId;
			return;
		}
		if (watched.current !== live.jobId) return;
		watched.current = null;
		const freed = formatBytes(live.progress.freedBytes);
		if (live.status === "succeeded") {
			toast.success(
				`Cleanup finished: freed ${freed}, disk at ${live.progress.diskNow ?? "?"}%`,
			);
		} else {
			toast.error(`Cleanup ${live.status}: ${live.error ?? `freed ${freed}`}`);
		}
		void Promise.all([
			utils.cleanup.history.invalidate({ serverId }),
			utils.cleanup.preview.invalidate({ serverId }),
			utils.cleanup.summary.invalidate(),
		]);
	}, [live, active, serverId, utils]);

	const run = api.cleanup.run.useMutation({
		onSuccess: async (result) => {
			if (result.approvalId) {
				toast.info("Cleanup waits for a person to approve it");
			} else {
				toast.success(
					"Cleanup started. You can close this window; it keeps running.",
				);
			}
			setHidden(null);
			// Watch this job even if the first read already finds it finished.
			if (result.jobId) watched.current = result.jobId;
			await current.refetch();
		},
		onError: (error) => {
			toast.error(error.message);
			// A conflict means a run is going; show it.
			void current.refetch();
		},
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
	const total = (preview.data?.items ?? [])
		.filter((item) => !item.onlyWhenFull || (disk ?? 0) >= threshold)
		.filter((item) => !item.off)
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

			{showProgress && live && (
				<CleanupProgressTile
					run={live}
					active={active}
					onHide={() => setHidden(live.jobId)}
				/>
			)}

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
								description={`Removes ${
									(preview.data?.items ?? [])
										.filter((item) => !item.off && !item.onlyWhenFull)
										.map((item) => CATEGORY[item.category].label.toLowerCase())
										.join(", ") || "nothing"
								}. CI caches go too, oldest first, while the disk is over ${threshold}%. Protected containers stay and nothing running is stopped.`}
								onClick={() => run.mutate({ serverId })}
								disabled={active}
							>
								<Button
									size="sm"
									isLoading={run.isPending || active}
									disabled={!!preview.error || active}
									title={
										active
											? "A cleanup is running on this server. Its progress shows above."
											: undefined
									}
								>
									<Eraser className="size-4" />
									{active ? "Cleaning" : "Clean now"}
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
									muted={!!item.off}
									remove={item.remove}
									keep={item.keep}
									note={
										item.off
											? `${TIDY_NOTE[item.category] ? `${TIDY_NOTE[item.category]} ` : ""}${item.off}.`
											: item.tidy
												? TIDY_NOTE[item.category]
												: item.onlyWhenFull
													? `Only while the disk is over ${threshold}%, least recently used first. Caches a running job holds stay.`
													: item.category === "images"
														? preview.data?.steps.images === "dangling"
															? "Untagged layers no container uses."
															: "Untagged, or older than a day, and not used by any container, running or stopped."
														: item.category === "logs"
															? "Log files no kept deployment points at."
															: item.category === "containers"
																? "Stopped containers that aren't protected."
																: item.category === "volumes"
																	? "Anonymous volumes no container uses. Named volumes stay."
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
				<CleanupSteps serverId={serverId} steps={preview.data.steps} />
			) : (
				<TileSkeleton span={7} lines={5} />
			)}

			{preview.data ? (
				<TidySettings serverId={serverId} tidy={preview.data.tidy} />
			) : (
				<TileSkeleton span={5} lines={4} />
			)}

			<Tile
				span={12}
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
