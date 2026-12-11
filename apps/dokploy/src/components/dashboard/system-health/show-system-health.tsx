import {
	AlertTriangle,
	CheckCircle2,
	HardDrive,
	HeartPulse,
	Loader2,
	RefreshCw,
	ServerIcon,
	Wrench,
	XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	EmptyState,
	Tile,
	type TileSpan,
} from "~/components/shared/layout";
import { PageHeader } from "~/components/shared/page-header";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Progress } from "~/components/ui/progress";
import { Skeleton } from "~/components/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { useHealthCheckAfterMutation } from "~/hooks/use-health-check-after-mutation";
import { api } from "~/utils/api";
import { ResolveDockerDrift } from "./resolve-docker-drift";

type Verdict = "pass" | "warn" | "fail" | "na" | "unknown";

/**
 * The severity thresholds already used elsewhere in the panel (fleet overview
 * and the docker health network table): healthy under 70%, warning under 90%.
 */
const percentVerdict = (value: number | undefined): Verdict => {
	if (value === undefined || Number.isNaN(value)) return "unknown";
	if (value >= 90) return "fail";
	if (value >= 70) return "warn";
	return "pass";
};

const VERDICT_STYLES: Record<Verdict, string> = {
	pass: "text-emerald-500",
	warn: "text-amber-500",
	fail: "text-destructive",
	na: "text-muted-foreground",
	unknown: "text-muted-foreground",
};

const VerdictBadge = ({
	verdict,
	labels,
}: {
	verdict: Verdict;
	labels?: Partial<Record<Verdict, string>>;
}) => {
	const label =
		labels?.[verdict] ??
		{
			pass: "OK",
			warn: "Warning",
			fail: "Problem",
			na: "Not applicable",
			unknown: "Unknown",
		}[verdict];
	const variant =
		verdict === "pass"
			? "green"
			: verdict === "fail"
				? "red"
				: verdict === "warn"
					? "yellow"
					: verdict === "na"
						? "outline"
						: "secondary";
	return (
		<Badge variant={variant} className="whitespace-nowrap">
			{label}
		</Badge>
	);
};

const CheckListSkeleton = ({ rows }: { rows: number }) => (
	<ul aria-hidden className="flex flex-col">
		{Array.from({ length: rows }, (_, row) => (
			<li
				key={row}
				className="flex min-h-12 items-start gap-4 border-b border-border/70 py-3 last:border-b-0"
			>
				<Skeleton className="h-5 w-14 rounded-full" />
				<div className="flex flex-1 flex-col gap-1.5 pt-0.5">
					<Skeleton className="h-3.5 w-32" />
					<Skeleton className="h-3 w-48 opacity-70" />
				</div>
			</li>
		))}
	</ul>
);

const TableSkeleton = ({ rows }: { rows: number }) => (
	<div aria-hidden className="overflow-hidden rounded-lg border border-border">
		<div className="h-10 border-b border-border bg-muted/30" />
		{Array.from({ length: rows }, (_, row) => (
			<div
				key={row}
				className="flex h-[49px] items-center gap-6 border-b border-border/60 px-3 last:border-b-0"
			>
				<Skeleton className="h-3.5 w-32" />
				<Skeleton className="ml-auto h-3.5 w-16" />
				<Skeleton className="h-3.5 w-16" />
			</div>
		))}
	</div>
);

/** A tile that reports honestly when its query is loading or failed. */
const HealthSection = ({
	title,
	description,
	isLoading,
	error,
	unavailableNote,
	span = 12,
	skeleton,
	children,
}: {
	title: string;
	description?: string;
	isLoading: boolean;
	error?: { message: string } | null;
	unavailableNote?: string;
	span?: TileSpan;
	skeleton?: React.ReactNode;
	children: React.ReactNode;
}) => (
	<Tile span={span} title={title} description={description}>
		{isLoading ? (
			<div role="status" aria-label={`Checking ${title.toLowerCase()}`}>
				{skeleton ?? <CheckListSkeleton rows={2} />}
			</div>
		) : error ? (
			<EmptyState
				icon={AlertTriangle}
				title="Unavailable"
				description={unavailableNote ?? error.message}
				className="border-0 p-0"
			/>
		) : (
			children
		)}
	</Tile>
);

const StatusRow = ({
	label,
	verdict,
	detail,
	raw,
	action,
}: {
	label: string;
	verdict: Verdict;
	detail?: string;
	/** The error as the probe returned it, folded away under the summary. */
	raw?: string;
	/** A one-click fix, rendered next to the badge when the check can be fixed. */
	action?: React.ReactNode;
}) => (
	<li className="flex min-h-12 items-start gap-4 border-b border-border/70 py-3 last:border-b-0">
		<div className="flex w-28 shrink-0 pt-0.5">
			<VerdictBadge verdict={verdict} />
		</div>
		<div className="flex min-w-0 flex-1 flex-col gap-0.5">
			<span className="text-sm leading-5 font-medium">{label}</span>
			{detail ? (
				<span className="text-[13px] leading-5 break-words text-muted-foreground">
					{detail}
				</span>
			) : null}
			{raw && raw !== detail ? (
				<details className="text-xs text-muted-foreground">
					<summary className="w-fit cursor-pointer select-none hover:text-foreground">
						Details
					</summary>
					<code className="mt-1 block font-mono break-words whitespace-pre-wrap">
						{raw}
					</code>
				</details>
			) : null}
		</div>
		{action ? <div className="flex shrink-0 items-center">{action}</div> : null}
	</li>
);

const UsageBar = ({
	label,
	percent,
	detail,
}: {
	label: string;
	percent: number | undefined;
	detail?: string;
}) => {
	const verdict = percentVerdict(percent);
	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex items-center justify-between">
				<span className="text-sm font-medium">{label}</span>
				<span
					className={`text-sm font-medium tabular-nums ${VERDICT_STYLES[verdict]}`}
				>
					{percent === undefined ? "—" : `${percent.toFixed(0)}%`}
				</span>
			</div>
			<Progress value={percent ?? 0} className="h-2" />
			{detail ? (
				<span className="text-xs text-muted-foreground">{detail}</span>
			) : null}
		</div>
	);
};

type Check = { verdict: Verdict; detail?: string; raw?: string };

const NOT_HERE = /no such (service|container)|not found/i;

/**
 * Postgres and Traefik are probed as the services a standard install creates.
 * When they don't exist on this host they are run some other way, which is not
 * a fault of this panel.
 */
const infraCheck = (
	name: string,
	value: { status: string; message?: string },
): Check => {
	if (value.status === "healthy") return { verdict: "pass" };
	const raw = value.message;
	const postgres = name === "postgres";
	if (raw && NOT_HERE.test(raw)) {
		return {
			verdict: "na",
			detail: postgres
				? "Postgres doesn't run as a Swarm service on this host."
				: "Traefik isn't managed by this Dokploy instance.",
			raw,
		};
	}
	return {
		verdict: "fail",
		detail: postgres
			? "Postgres isn't accepting connections."
			: "Traefik isn't running.",
		raw,
	};
};

const TRAEFIK_CAPABILITIES = new Set(["traefikDashboard", "traefikConfig"]);

const capabilityCheck = (
	name: string,
	value: { available: boolean; detail: string },
	dockerUp: boolean,
	traefikManaged: boolean,
): Check => {
	if (value.available) return { verdict: "pass" };
	// Without Docker every other probe fails too; only Docker is the problem.
	if (!dockerUp && name !== "docker") {
		return { verdict: "na", detail: "Needs a reachable Docker daemon." };
	}
	if (
		(name === "traefik" || TRAEFIK_CAPABILITIES.has(name)) &&
		!traefikManaged
	) {
		return {
			verdict: "na",
			detail:
				name === "traefik"
					? "Traefik isn't managed by this Dokploy instance."
					: "Needs a Traefik managed by this Dokploy instance.",
		};
	}
	return { verdict: "fail", detail: value.detail || undefined };
};

export const ShowSystemHealth = ({ serverId }: { serverId?: string }) => {
	const utils = api.useUtils();
	const serverArg: { serverId?: string } = serverId ? { serverId } : {};

	const { data: auth } = api.user.get.useQuery();
	const isAdmin = auth?.role === "owner" || auth?.role === "admin";

	const capabilities = api.settings.getHostCapabilities.useQuery(serverArg);
	const infrastructure = api.settings.checkInfrastructureHealth.useQuery();
	const fleet = api.server.fleetOverview.useQuery();
	const diskUsage = api.dockerDiskUsage.getDiskUsage.useQuery(serverArg);
	const version = api.settings.getDokployVersion.useQuery();

	const queries = [
		capabilities,
		infrastructure,
		fleet,
		diskUsage,
		version,
	] as const;
	const anyLoading = queries.some((query) => query.isLoading);

	const { mutateAsync: toggleDashboard, isPending: isTogglingDashboard } =
		api.settings.toggleDashboard.useMutation();

	// Publishing the port recreates the Traefik container, so the panel can go
	// briefly unreachable behind it; wait for /api/health before re-probing.
	const { execute: publishPortWithHealthCheck, isExecuting: isPublishingPort } =
		useHealthCheckAfterMutation({
			initialDelay: 5000,
			pollInterval: 4000,
			successMessage: "Traefik dashboard port published",
			onSuccess: () => {
				void utils.settings.getHostCapabilities.invalidate();
				void utils.settings.haveTraefikDashboardPortEnabled.invalidate();
			},
		});

	const publishTraefikDashboardPort = async () => {
		try {
			await publishPortWithHealthCheck(() =>
				toggleDashboard({ enableDashboard: true, serverId }),
			);
		} catch (error) {
			toast.error(
				error instanceof Error
					? error.message
					: "Failed to publish the Traefik dashboard port.",
			);
		}
	};

	/** The one-click fix for a capability, when the panel has one. */
	const remediationFor = (
		remediation: string | undefined | null,
	): React.ReactNode => {
		if (remediation !== "publish-traefik-dashboard-port" || !isAdmin) {
			return null;
		}
		return (
			<DialogAction
				title="Publish the Traefik dashboard port"
				description={
					<div className="space-y-4">
						<AlertBlock type="warning">
							The Traefik container will be recreated. It is deleted and created
							again, which can briefly interrupt traffic to your applications.
						</AlertBlock>
						<p>
							This publishes port 8080 on this host's loopback address only,
							because the dashboard has no login. Open it through an SSH tunnel
							(<code>ssh -L 8080:127.0.0.1:8080 your-server</code>). If
							something else is already listening there the change is rejected
							and nothing is recreated.
						</p>
					</div>
				}
				type="default"
				disabled={isTogglingDashboard || isPublishingPort}
				onClick={publishTraefikDashboardPort}
			>
				<Button
					variant="outline"
					size="sm"
					disabled={isTogglingDashboard || isPublishingPort}
				>
					{isTogglingDashboard || isPublishingPort ? (
						<Loader2 className="size-3.5 animate-spin" />
					) : (
						<Wrench className="size-3.5" />
					)}
					Publish &amp; retry
				</Button>
			</DialogAction>
		);
	};

	const refreshAll = async () => {
		await Promise.all([
			utils.settings.getHostCapabilities.invalidate(),
			utils.settings.checkInfrastructureHealth.invalidate(),
			utils.server.fleetOverview.invalidate(),
			utils.dockerDiskUsage.getDiskUsage.invalidate(),
			utils.settings.getDokployVersion.invalidate(),
		]);
	};

	// Only count checks that actually resolved. A loading or failed query is
	// reported as unknown rather than silently treated as healthy.
	const dockerUp = capabilities.data?.docker.available ?? false;
	const traefikManaged = capabilities.data?.traefik.available ?? false;
	const capabilityEntries = capabilities.data
		? Object.entries(capabilities.data).map(
				([name, value]) =>
					[
						name,
						value,
						capabilityCheck(name, value, dockerUp, traefikManaged),
					] as const,
			)
		: [];
	const infraEntries = infrastructure.data
		? Object.entries(infrastructure.data).map(
				([name, value]) => [name, infraCheck(name, value)] as const,
			)
		: [];
	const checks = [
		...capabilityEntries.map(([, , check]) => check),
		...infraEntries.map(([, check]) => check),
	];
	const failing = checks.filter((check) => check.verdict === "fail").length;
	const unreachableServers = (fleet.data?.servers ?? []).filter(
		(row) => !row.reachable,
	).length;

	const overall: Verdict = anyLoading
		? "unknown"
		: failing > 0
			? "fail"
			: unreachableServers > 0
				? "warn"
				: "pass";

	return (
		<>
			<PageHeader
				title="System health"
				description={
					<span className="flex items-center gap-2">
						{overall === "pass" ? (
							<CheckCircle2 className="size-4 shrink-0 text-emerald-500" />
						) : overall === "fail" ? (
							<XCircle className="size-4 shrink-0 text-destructive" />
						) : overall === "warn" ? (
							<AlertTriangle className="size-4 shrink-0 text-amber-500" />
						) : (
							<HeartPulse className="size-4 shrink-0" />
						)}
						<span>
							{[
								overall === "pass"
									? "All checks pass"
									: overall === "fail"
										? `${failing} ${failing === 1 ? "check needs" : "checks need"} attention`
										: overall === "warn"
											? `${unreachableServers} ${unreachableServers === 1 ? "server is" : "servers are"} unreachable`
											: "Running checks",
								version.data ? `Dokploy ${version.data}` : null,
							]
								.filter(Boolean)
								.join(" · ")}
						</span>
					</span>
				}
				actions={
					<Button variant="outline" onClick={refreshAll} disabled={anyLoading}>
						{anyLoading ? (
							<Loader2 className="size-4 animate-spin" />
						) : (
							<RefreshCw className="size-4" />
						)}
						Refresh
					</Button>
				}
			/>

			<Bento>
				<HealthSection
					title="Core services"
					description="Postgres and Traefik, probed inside their running containers."
					isLoading={infrastructure.isLoading}
					error={infrastructure.error}
					unavailableNote="Infrastructure health is restricted to organization admins."
					span={4}
				>
					<ul className="flex flex-col">
						{infraEntries.map(([name, check]) => (
							<StatusRow
								key={name}
								label={name === "postgres" ? "Postgres" : "Traefik"}
								verdict={check.verdict}
								detail={check.detail}
								raw={check.raw}
							/>
						))}
					</ul>
				</HealthSection>

				<HealthSection
					title="Host capabilities"
					description="What the panel can reach on this host."
					isLoading={capabilities.isLoading}
					error={capabilities.error}
					span={8}
					skeleton={<CheckListSkeleton rows={3} />}
				>
					<ul className="grid gap-x-6 xl:grid-cols-2 xl:[&>li:nth-last-child(2):nth-child(odd)]:border-b-0">
						{capabilityEntries.map(([name, value, check]) => (
							<StatusRow
								key={name}
								label={
									{
										docker: "Docker daemon",
										swarm: "Swarm",
										traefik: "Traefik container",
										traefikDashboard: "Traefik dashboard port",
										traefikConfig: "Traefik config directory",
									}[name] ?? name
								}
								verdict={check.verdict}
								detail={check.detail}
								action={
									check.verdict === "fail"
										? remediationFor(value.remediation)
										: null
								}
							/>
						))}
					</ul>
				</HealthSection>

				<HealthSection
					title="Fleet"
					description="Reachability and headroom for every server in this organization."
					isLoading={fleet.isLoading}
					error={fleet.error}
					skeleton={<TableSkeleton rows={2} />}
				>
					{(fleet.data?.servers ?? []).length === 0 ? (
						<EmptyState
							icon={ServerIcon}
							title="No servers registered"
							className="border-0 p-0"
						/>
					) : (
						<div className="flex flex-col gap-4">
							{fleet.data?.drift?.dockerVersions &&
							fleet.data.drift.dockerVersions.length > 1 ? (
								<div className="flex flex-col gap-3 rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
									<div className="flex items-center gap-2.5">
										<AlertTriangle className="size-4 shrink-0 text-amber-500" />
										<span className="text-sm">
											Docker version drift across servers:{" "}
											{fleet.data.drift.dockerVersions.join(", ")}
										</span>
									</div>
									{isAdmin ? (
										<ResolveDockerDrift
											servers={fleet.data.servers}
											onUpgraded={() => utils.server.fleetOverview.invalidate()}
										>
											<Button
												variant="outline"
												size="sm"
												className="shrink-0 gap-1.5"
											>
												<Wrench className="size-3.5" />
												Resolve drift
											</Button>
										</ResolveDockerDrift>
									) : null}
								</div>
							) : null}
							<div className="overflow-hidden rounded-lg border border-border">
								<Table>
									<TableHeader>
										<TableRow>
											<TableHead>Server</TableHead>
											<TableHead>Status</TableHead>
											<TableHead>Docker</TableHead>
											<TableHead className="text-right">Containers</TableHead>
											<TableHead className="text-right">Disk</TableHead>
											<TableHead className="text-right">Memory</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{(fleet.data?.servers ?? []).map((row) => (
											<TableRow key={row.serverId ?? "dokploy-host"}>
												<TableCell>
													<div className="flex items-center gap-2">
														<ServerIcon className="size-4 text-muted-foreground" />
														<span className="font-medium">{row.name}</span>
													</div>
												</TableCell>
												<TableCell>
													{row.reachable ? (
														<VerdictBadge
															verdict="pass"
															labels={{ pass: "Reachable" }}
														/>
													) : (
														<div className="flex flex-col gap-1">
															<VerdictBadge
																verdict="fail"
																labels={{ fail: "Unreachable" }}
															/>
															{row.error ? (
																<span className="text-xs text-muted-foreground">
																	{row.error}
																</span>
															) : null}
														</div>
													)}
												</TableCell>
												<TableCell className="tabular-nums">
													{row.dockerVersion ?? "—"}
												</TableCell>
												<TableCell className="text-right tabular-nums">
													{row.containersRunning ?? "—"}
													{row.containersTotal !== undefined
														? ` / ${row.containersTotal}`
														: ""}
												</TableCell>
												<TableCell
													className={`text-right font-medium tabular-nums ${VERDICT_STYLES[percentVerdict(row.diskUsedPercent)]}`}
												>
													{row.diskUsedPercent === undefined
														? "—"
														: `${row.diskUsedPercent.toFixed(0)}%`}
												</TableCell>
												<TableCell
													className={`text-right font-medium tabular-nums ${VERDICT_STYLES[percentVerdict(row.memUsedPercent)]}`}
												>
													{row.memUsedPercent === undefined
														? "—"
														: `${row.memUsedPercent.toFixed(0)}%`}
												</TableCell>
											</TableRow>
										))}
									</TableBody>
								</Table>
							</div>
						</div>
					)}
				</HealthSection>

				<HealthSection
					title="Docker disk usage"
					description="Space held by images, containers, volumes and build cache."
					isLoading={diskUsage.isLoading}
					error={diskUsage.error}
					skeleton={<TableSkeleton rows={4} />}
				>
					{(diskUsage.data ?? []).length === 0 ? (
						<EmptyState
							icon={HardDrive}
							title="No disk usage reported"
							className="border-0 p-0"
						/>
					) : (
						<div className="overflow-hidden rounded-lg border border-border">
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead>Type</TableHead>
										<TableHead className="text-right">Total</TableHead>
										<TableHead className="text-right">Active</TableHead>
										<TableHead className="text-right">Size</TableHead>
										<TableHead className="text-right">Reclaimable</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{(diskUsage.data ?? []).map((item) => (
										<TableRow key={item.type}>
											<TableCell className="font-medium">{item.type}</TableCell>
											<TableCell className="text-right tabular-nums">
												{item.totalCount}
											</TableCell>
											<TableCell className="text-right tabular-nums">
												{item.active}
											</TableCell>
											<TableCell className="text-right tabular-nums">
												{item.size}
											</TableCell>
											<TableCell className="text-right text-muted-foreground tabular-nums">
												{item.reclaimable}
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						</div>
					)}
				</HealthSection>
			</Bento>
		</>
	);
};

export { UsageBar };
