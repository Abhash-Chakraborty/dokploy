import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import {
	ArrowUpCircle,
	CalendarClock,
	DatabaseBackup,
	FileText,
	Gauge,
	HardDrive,
	LifeBuoy,
	MemoryStick,
	PackageOpen,
	PauseCircle,
	RotateCcw,
	ShieldAlert,
	TrendingUp,
} from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { formatBytes } from "~/components/dashboard/settings/servers/cleanup/server-cleanup";
import { usageTone } from "~/components/dashboard/settings/servers/fleet-cells";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState, StatTile, Tile } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";

type Report = RouterOutputs["upkeep"]["report"];
type ServerRow = Report["servers"][number];
type Suggestion = RouterOutputs["upkeep"]["rightsizing"][number];

const GROWER: Record<string, string> = {
	volumes: "Volumes",
	images: "Images",
	containerLogs: "Container logs",
	journal: "System journal",
	buildCache: "Build cache",
};

const KIND_LABEL: Record<string, string> = {
	application: "App",
	postgres: "Postgres",
	mysql: "MySQL",
	mariadb: "MariaDB",
	mongo: "Mongo",
	redis: "Redis",
};

const ago = (value: string | Date) =>
	formatDistanceToNow(new Date(value), { addSuffix: true });

export const DiskTrend = ({ points }: { points: { percent: number }[] }) => {
	if (points.length < 2) {
		return (
			<span className="text-xs text-muted-foreground">
				Trend shows after a few readings
			</span>
		);
	}
	const values = points.map((point) => point.percent);
	const max = Math.max(...values, 1);
	const min = Math.min(...values);
	const range = max - min || 1;
	const path = values
		.map(
			(value, index) =>
				`${((index / (values.length - 1)) * 120).toFixed(1)},${(30 - ((value - min) / range) * 26).toFixed(1)}`,
		)
		.join(" ");
	return (
		<svg
			viewBox="0 0 120 32"
			className="h-8 w-32 shrink-0 text-primary"
			role="img"
			aria-label={`Disk use from ${min}% to ${max}% over the last two weeks`}
		>
			<polyline
				points={path}
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinejoin="round"
			/>
		</svg>
	);
};

const Finding = ({
	icon: Icon,
	tone,
	children,
}: {
	icon: typeof HardDrive;
	tone?: "warn" | "bad";
	children: ReactNode;
}) => (
	<li className="flex items-start gap-2.5 text-sm">
		<Icon
			className={cn(
				"mt-0.5 size-4 shrink-0 text-muted-foreground",
				tone === "warn" && "text-amber-500",
				tone === "bad" && "text-red-600 dark:text-red-400",
			)}
			aria-hidden
		/>
		<span className="min-w-0">{children}</span>
	</li>
);

const ServerTile = ({ row }: { row: ServerRow }) => {
	const findings: ReactNode[] = [];
	if (row.forecast.daysToFull !== null) {
		findings.push(
			<Finding
				key="full"
				icon={TrendingUp}
				tone={row.forecast.daysToFull < 14 ? "bad" : "warn"}
			>
				Full in about {row.forecast.daysToFull} days at{" "}
				{formatBytes(row.forecast.bytesPerDay)} a day
			</Finding>,
		);
	}
	for (const grower of row.growers.slice(0, 3)) {
		findings.push(
			<Finding key={`grew-${grower.category}`} icon={HardDrive}>
				{GROWER[grower.category] ?? grower.category} grew{" "}
				{formatBytes(grower.bytes)} this week
			</Finding>,
		);
	}
	for (const cert of row.certs) {
		findings.push(
			<Finding
				key={`cert-${cert.domain}`}
				icon={ShieldAlert}
				tone={cert.daysLeft <= 3 ? "bad" : "warn"}
			>
				<span className="font-mono text-xs">{cert.domain}</span>{" "}
				{cert.daysLeft < 0
					? "certificate expired"
					: `certificate expires in ${cert.daysLeft} day${cert.daysLeft === 1 ? "" : "s"}`}
				{cert.source === "custom" ? " (uploaded)" : ""}
			</Finding>,
		);
	}
	for (const service of row.stopped) {
		findings.push(
			<Finding key={`stopped-${service.name}`} icon={PauseCircle}>
				<span className="font-mono text-xs">{service.name}</span> stopped{" "}
				{ago(service.since)}
			</Finding>,
		);
	}
	if (row.orphanVolumes.length > 0) {
		findings.push(
			<Finding key="volumes" icon={PackageOpen} tone="warn">
				{row.orphanVolumes.length} leftover volume
				{row.orphanVolumes.length === 1 ? "" : "s"} from deleted services.
				Remove them from the server's cleanup.
			</Finding>,
		);
	}
	if (row.logs?.unlimited) {
		findings.push(
			<Finding key="logs" icon={FileText} tone="warn">
				{row.logs.unlimited} service{row.logs.unlimited === 1 ? "" : "s"}{" "}
				without log limits. They get them on the next deploy.
			</Finding>,
		);
	}
	return (
		<Tile
			span={6}
			title={
				<span className="flex items-center gap-2">
					<span
						className={cn(
							"size-2 rounded-full",
							row.reachable ? "bg-status-running" : "bg-status-failed",
						)}
						aria-hidden
					/>
					{row.name}
				</span>
			}
			description={
				row.disk
					? `${formatBytes(row.disk.usedBytes)} of ${formatBytes(row.disk.totalBytes)} used${row.logs ? ` · container logs ${formatBytes(row.logs.bytes)}` : ""}`
					: "Did not answer over SSH"
			}
			actions={
				row.disk ? (
					<span
						className={cn(
							"text-lg font-semibold tabular-nums",
							usageTone(row.disk.percent),
						)}
					>
						{row.disk.percent}%
					</span>
				) : undefined
			}
		>
			<div className="flex items-center justify-between gap-3 rounded-lg bg-muted/40 p-3">
				<span className="flex flex-col gap-0.5">
					<span className="text-sm font-medium">Disk, last 14 days</span>
					<span className="text-xs text-muted-foreground">
						{row.forecast.daysToFull === null
							? "Not growing enough to forecast"
							: `Growing ${formatBytes(row.forecast.bytesPerDay)} a day`}
					</span>
				</span>
				<DiskTrend points={row.trend} />
			</div>
			{findings.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					Nothing to do here: no growth worth a look, no expiring certificates,
					no long-stopped services or leftovers.
				</p>
			) : (
				<ul className="flex flex-col gap-2">{findings}</ul>
			)}
		</Tile>
	);
};

export const RightsizeList = ({
	rows,
	isPending,
	compact,
}: {
	rows: Suggestion[] | undefined;
	isPending: boolean;
	compact?: boolean;
}) => {
	const utils = api.useUtils();
	const apply = api.upkeep.applyRightsizing.useMutation({
		onSuccess: async (result) => {
			toast.success(
				`${result.name} reserves ${formatBytes(result.suggestedBytes)} after its next deploy`,
			);
			await utils.upkeep.rightsizing.invalidate();
		},
		onError: (error) => toast.error(error.message),
	});
	if (isPending) {
		return (
			<div className="flex flex-col gap-2">
				<Skeleton className="h-12" />
				<Skeleton className="h-12 opacity-70" />
			</div>
		);
	}
	if (!rows || rows.length === 0) {
		return compact ? null : (
			<EmptyState
				icon={MemoryStick}
				title="Every service fits its memory"
				description="Suggestions appear after a week of memory readings, for services that use under 30% of what they reserve or have no limit."
				hints={[
					"Readings are taken every 30 minutes",
					"Applying one changes the next deploy, not the running service",
				]}
			/>
		);
	}
	return (
		<ul className="flex flex-col">
			{rows.map((row) => (
				<li
					key={`${row.kind}-${row.id}`}
					className="t-route flex flex-wrap items-center gap-3 border-b border-border/50 py-2.5 last:border-b-0"
				>
					<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
						<MemoryStick className="size-4" aria-hidden />
					</span>
					<span className="flex min-w-0 flex-1 flex-col">
						<span className="flex items-center gap-2 text-sm font-medium">
							{!compact && (
								<Link
									to="/dashboard/project/$projectId/environment/$environmentId"
									params={{
										projectId: row.projectId,
										environmentId: row.environmentId,
									}}
									className="truncate hover:underline"
								>
									{row.name}
								</Link>
							)}
							{compact && <span>Suggested memory</span>}
							{!compact && (
								<Badge variant="outline" className="text-[10px]">
									{KIND_LABEL[row.kind] ?? row.kind}
								</Badge>
							)}
						</span>
						<span className="text-xs text-muted-foreground tabular-nums">
							Uses {formatBytes(row.p95Bytes)} at peak (p95 over 7 days)
							{row.currentBytes
								? `, reserves ${formatBytes(row.currentBytes)}`
								: ", no memory limit"}
						</span>
					</span>
					<span className="text-sm font-medium tabular-nums">
						{formatBytes(row.suggestedBytes)}
					</span>
					<DialogAction
						type="default"
						title={`Size ${row.name} to ${formatBytes(row.suggestedBytes)}?`}
						description={`Reserves ${formatBytes(row.suggestedBytes)} and caps it at ${formatBytes(row.suggestedBytes * 2)}. Nothing changes until the next deploy. If it then needs more than the cap, Docker restarts it.`}
						onClick={() => apply.mutate({ kind: row.kind, id: row.id })}
					>
						<Button
							size="sm"
							variant="secondary"
							isLoading={
								apply.isPending &&
								apply.variables?.id === row.id &&
								apply.variables?.kind === row.kind
							}
						>
							Apply
						</Button>
					</DialogAction>
				</li>
			))}
		</ul>
	);
};

export const UpkeepPage = () => {
	const { data, isPending, error, refetch, isFetching } =
		api.upkeep.report.useQuery(undefined, {
			retry: false,
			refetchOnWindowFocus: false,
		});
	const rightsizing = api.upkeep.rightsizing.useQuery(undefined, {
		retry: false,
	});
	const servers = data?.servers ?? [];
	const soonest = servers
		.map((row) => row.forecast.daysToFull)
		.filter((days): days is number => days !== null)
		.sort((a, b) => a - b)[0];
	const certs = servers.reduce((sum, row) => sum + row.certs.length, 0);
	const leftovers = servers.reduce(
		(sum, row) => sum + row.orphanVolumes.length + row.stopped.length,
		0,
	);
	const value = (node: ReactNode) =>
		isPending ? <Skeleton className="my-1.5 h-5 w-16" /> : node;

	return (
		<PageContainer>
			<PageHeader
				title="Upkeep"
				description="Where each server is heading, and what needs a person: growth, certificates, backups, drills and leftovers. Measured every 6 hours and sent as a digest on Mondays."
				actions={
					<>
						<Button
							variant="ghost"
							size="sm"
							onClick={async () => {
								await refetch();
							}}
							isLoading={isFetching && !isPending}
						>
							<RotateCcw className="size-4" />
							Re-check
						</Button>
						<Button variant="ghost" size="sm" asChild>
							<Link to="/dashboard/recovery">
								<LifeBuoy className="size-4" />
								Recovery
							</Link>
						</Button>
					</>
				}
			/>
			<Bento>
				<StatTile
					label="Closest to full"
					value={value(
						soonest === undefined ? "Not growing" : `${soonest} days`,
					)}
					hint={
						soonest === undefined
							? "No disk grows steadily"
							: "At the rate of the last two weeks"
					}
				/>
				<StatTile
					label="Certificates expiring"
					value={value(
						<span className={cn(certs > 0 && "text-amber-500")}>{certs}</span>,
					)}
					hint="Within 14 days"
				/>
				<StatTile
					label="Backups older than 48 h"
					value={value(
						<span
							className={cn(
								(data?.staleBackups.length ?? 0) > 0 &&
									"text-red-600 dark:text-red-400",
							)}
						>
							{data?.staleBackups.length ?? 0}
						</span>,
					)}
					hint={
						data?.failedDrills.length
							? `${data.failedDrills.length} failed drill${data.failedDrills.length === 1 ? "" : "s"}`
							: "No failed drills"
					}
				/>
				<StatTile
					label="Leftovers"
					value={value(leftovers)}
					hint="Stopped 30+ days or leftover volumes"
				/>

				{error && (
					<Tile span={12}>
						<AlertBlock type="error">{error.message}</AlertBlock>
					</Tile>
				)}

				{isPending ? (
					<>
						<TileSkeleton span={6} lines={5} />
						<TileSkeleton span={6} lines={5} />
					</>
				) : (
					servers.map((row) => (
						<ServerTile key={row.serverId ?? "host"} row={row} />
					))
				)}

				{isPending ? (
					<TileSkeleton span={7} lines={4} />
				) : (
					<Tile
						span={7}
						title="Databases without a recent backup"
						description="No successful backup in the last 48 hours, or no backup set up at all."
					>
						{data?.staleBackups.length ? (
							<ul className="flex flex-col">
								{data.staleBackups.map((row) => (
									<li
										key={row.id}
										className="t-route flex items-center gap-3 border-b border-border/50 py-2 last:border-b-0"
									>
										<DatabaseBackup className="size-4 shrink-0 text-muted-foreground" />
										<span className="min-w-0 flex-1 truncate text-sm">
											{row.name}
										</span>
										<Badge variant="outline" className="text-[10px]">
											{KIND_LABEL[row.kind] ?? row.kind}
										</Badge>
										<span className="text-xs text-muted-foreground">
											{!row.covered
												? "No backup set up"
												: row.lastSuccessAt
													? `Last good ${ago(row.lastSuccessAt)}`
													: "Never succeeded"}
										</span>
									</li>
								))}
							</ul>
						) : (
							<EmptyState
								icon={DatabaseBackup}
								title="Every database is backed up"
								description="Each one has a successful backup from the last 48 hours."
							/>
						)}
					</Tile>
				)}

				{isPending ? (
					<TileSkeleton span={5} lines={4} />
				) : (
					<Tile
						span={5}
						title="Drills and updates"
						description="Restore drills that failed last time, and whether Dokploy has a newer release."
					>
						<ul className="flex flex-col gap-2">
							{data?.failedDrills.map((row) => (
								<Finding key={`${row.name}-${row.at}`} icon={Gauge} tone="bad">
									{row.name}: drill failed {ago(row.at)}
									{row.error ? (
										<span className="block truncate font-mono text-xs text-muted-foreground">
											{row.error}
										</span>
									) : null}
								</Finding>
							))}
							{data?.failedDrills.length === 0 && (
								<Finding icon={Gauge}>Every last restore drill passed.</Finding>
							)}
							<Finding
								icon={ArrowUpCircle}
								tone={data?.update ? "warn" : undefined}
							>
								{data?.update
									? `Dokploy ${data.update.latest} is out; this server runs ${data.update.current}. Update from Settings.`
									: "Dokploy is up to date."}
							</Finding>
							<Finding icon={CalendarClock}>
								Report from {data ? ago(data.generatedAt) : "now"}.
							</Finding>
						</ul>
					</Tile>
				)}

				<Tile
					span={12}
					title="Right-sizing"
					description="Services that use far less memory than they reserve, or run without a limit. Applying a size takes effect on the next deploy."
				>
					<RightsizeList
						rows={rightsizing.data}
						isPending={rightsizing.isPending}
					/>
				</Tile>
			</Bento>
		</PageContainer>
	);
};
