import { Link, type LinkProps, linkOptions } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import { Lock, Rocket, Server } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import {
	DeploymentThumb,
	useDeploymentPreviews,
} from "~/components/abhash/previews/deployment-previews";
import { previewSrc } from "~/components/abhash/previews/format";
import { Bento, EmptyState, Tile } from "~/components/shared/layout";
import { StatusPill, useLiveServices } from "~/components/shared/live-status";
import { PageHeader } from "~/components/shared/page-header";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { extractServices } from "~/lib/services";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { useRefreshInterval } from "~/utils/hooks/use-platform-defaults";

type DeploymentStatus = "idle" | "running" | "done" | "error";

const statusDotClass: Record<string, string> = {
	done: "bg-status-running",
	running: "bg-status-deploying",
	error: "bg-status-failed",
	idle: "bg-status-stopped",
};

const plural = (count: number, one: string, many: string) =>
	`${count} ${count === 1 ? one : many}`;

function getServiceInfo(d: any) {
	const app = d.application;
	const comp = d.compose;
	const serverName: string =
		d.server?.name ?? app?.server?.name ?? comp?.server?.name ?? "Dokploy";
	if (app?.environment?.project && app.environment) {
		return {
			name: app.name as string,
			environment: app.environment.name as string,
			projectName: app.environment.project.name as string,
			serverName,
			link: linkOptions({
				to: "/dashboard/project/$projectId/environment/$environmentId/services/application/$applicationId",
				params: {
					projectId: app.environment.project.projectId,
					environmentId: app.environment.environmentId,
					applicationId: app.applicationId,
				},
			}),
		};
	}
	if (comp?.environment?.project && comp.environment) {
		return {
			name: comp.name as string,
			environment: comp.environment.name as string,
			projectName: comp.environment.project.name as string,
			serverName,
			link: linkOptions({
				to: "/dashboard/project/$projectId/environment/$environmentId/services/compose/$composeId",
				params: {
					projectId: comp.environment.project.projectId,
					environmentId: comp.environment.environmentId,
					composeId: comp.composeId,
				},
			}),
		};
	}
	return null;
}

function Stat({
	label,
	value,
	detail,
	to,
}: {
	label: string;
	value: ReactNode;
	detail?: ReactNode;
	to?: LinkProps["to"];
}) {
	const className =
		"t-tile-enter col-span-1 flex min-w-0 flex-col gap-1 rounded-xl border border-border/70 bg-card/40 px-4 py-3.5 @3xl/bento:col-span-3";
	const body = (
		<>
			<span className="text-[13px] text-muted-foreground">{label}</span>
			<span className="text-2xl font-semibold tracking-tight tabular-nums">
				{value}
			</span>
			{detail && (
				<span className="text-xs leading-5 text-muted-foreground">
					{detail}
				</span>
			)}
		</>
	);

	if (to) {
		return (
			<Link
				to={to}
				className={cn(
					className,
					"transition-colors duration-100 hover:border-foreground/30 hover:bg-muted/30",
				)}
			>
				{body}
			</Link>
		);
	}

	return <div className={className}>{body}</div>;
}

export const ShowHome = () => {
	const { data: homeStats } = api.project.homeStats.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canReadDeployments = !!permissions?.deployment.read;
	const canReadLogs = !!permissions?.logs.read;
	const refreshMs = useRefreshInterval("listsSeconds");
	const { data: deployments } = api.deployment.allCentralized.useQuery(
		undefined,
		{
			enabled: canReadDeployments,
			refetchInterval: refreshMs,
		},
	);

	const totals = homeStats ?? {
		projects: 0,
		environments: 0,
		applications: 0,
		compose: 0,
		databases: 0,
		services: 0,
	};
	const { data: projects } = api.project.all.useQuery();
	const liveState = useLiveServices();
	const attention = useMemo(
		() =>
			(projects ?? []).flatMap((project) =>
				project.environments.flatMap((environment) =>
					extractServices(environment as never).map((service) => ({
						id: service.id,
						name: service.name,
						project: project.name,
						environment: environment.name,
						href: `/dashboard/project/${project.projectId}/environment/${environment.environmentId}/services/${service.type}/${service.id}`,
						state: liveState(service.appName, service.serverId, service.status),
					})),
				),
			),
		[projects, liveState],
	);
	const tally = {
		running: 0,
		restarting: 0,
		failed: 0,
		stopped: 0,
		deploying: 0,
	};
	for (const item of attention) tally[item.state.tone] += 1;

	const recentDeployments = useMemo(() => {
		if (!deployments) return [];
		return [...deployments]
			.sort(
				(a, b) =>
					new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
			)
			.slice(0, 10);
	}, [deployments]);

	const allPreviews = useDeploymentPreviews(recentDeployments);
	// Only real captures earn a thumbnail here; a "no preview" placeholder on
	// every row of the overview is noise. The deployments page still shows them.
	const previews = useMemo(
		() =>
			new Map(
				Array.from(allPreviews).filter(
					([, row]) => row.status === "done" || row.status === "pending",
				),
			),
		[allPreviews],
	);

	const deployStats = useMemo(() => {
		const now = Date.now();
		const weekMs = 7 * 24 * 60 * 60 * 1000;
		const lastStart = now - weekMs;
		const prevStart = now - 2 * weekMs;

		const last: NonNullable<typeof deployments> = [];
		const prev: NonNullable<typeof deployments> = [];
		for (const d of deployments ?? []) {
			const t = new Date(d.createdAt).getTime();
			if (t >= lastStart) last.push(d);
			else if (t >= prevStart) prev.push(d);
		}

		const lastCount = last.length;
		const prevCount = prev.length;
		let delta: string | undefined;
		if (prevCount > 0) {
			const pct = Math.round(((lastCount - prevCount) / prevCount) * 100);
			delta = `${pct >= 0 ? "+" : ""}${pct}% vs prev 7d`;
		} else if (lastCount > 0) {
			delta = "no prior data";
		} else {
			delta = "no activity yet";
		}

		return { value: String(lastCount), delta };
	}, [deployments]);

	const unhealthy = attention.filter((item) =>
		["failed", "restarting"].includes(item.state.tone),
	);

	const healthRows = [
		{
			key: "running",
			label: "Running",
			count: tally.running,
			dot: "bg-status-running",
		},
		{
			key: "deploying",
			label: "Deploying",
			count: tally.deploying,
			dot: "bg-status-deploying",
		},
		{
			key: "restarting",
			label: "Restarting",
			count: tally.restarting,
			dot: "bg-status-restarting",
		},
		{
			key: "failed",
			label: "Failed",
			count: tally.failed,
			dot: "bg-status-failed",
		},
		{
			key: "stopped",
			label: "Stopped",
			count: tally.stopped,
			dot: "bg-status-stopped",
		},
	];
	const healthTotal = Math.max(1, attention.length);
	const latestPreviews = recentDeployments
		.map((d) => ({
			d,
			row: previews.get(d.deploymentId),
			info: getServiceInfo(d),
		}))
		.filter((x) => x.row?.status === "done" && x.info)
		.slice(0, 4);

	return (
		<div className="flex w-full flex-col gap-6">
			<PageHeader
				title="Overview"
				description={
					unhealthy.length > 0
						? `${unhealthy.length} ${unhealthy.length === 1 ? "service needs" : "services need"} attention`
						: "Everything you run is up."
				}
				actions={
					<Button asChild variant="secondary">
						<Link to="/dashboard/projects">All projects</Link>
					</Button>
				}
			/>

			<Bento>
				<Stat
					label="Projects"
					value={totals.projects}
					detail={plural(totals.environments, "environment", "environments")}
					to="/dashboard/projects"
				/>
				<Stat
					label="Services"
					value={totals.services}
					detail={`${plural(totals.applications, "app", "apps")} · ${totals.compose} compose · ${plural(totals.databases, "database", "databases")}`}
				/>
				<Stat
					label="Deploys this week"
					value={deployStats.value}
					detail={deployStats.delta}
					to="/dashboard/deployments"
				/>
				<Stat
					label="Running"
					value={
						<span className="flex items-baseline gap-2">
							{tally.running}
							<span className="text-[13px] font-normal text-muted-foreground">
								of {attention.length}
							</span>
						</span>
					}
					detail={
						tally.failed + tally.restarting > 0 ? (
							<span className="text-status-failed">
								{tally.failed + tally.restarting} down
							</span>
						) : (
							`${tally.stopped} stopped`
						)
					}
				/>

				<Tile
					span={8}
					title="Recent deployments"
					actions={
						canReadDeployments ? (
							<Button asChild variant="ghost" size="sm">
								<Link to="/dashboard/deployments">View all</Link>
							</Button>
						) : undefined
					}
					bodyClassName="px-0 pb-1 sm:px-0"
				>
					{!canReadDeployments ? (
						<EmptyState
							icon={Lock}
							title="You can't view deployments"
							description="Ask an admin for permission to read deployments."
							className="mx-4 mb-3 sm:mx-5"
						/>
					) : !deployments ? (
						<ListSkeleton rowHeight={44} className="px-4 sm:px-5" />
					) : recentDeployments.length === 0 ? (
						<EmptyState
							icon={Rocket}
							title="No deployments yet"
							description="Deploy a service from its project and it shows up here."
							className="mx-4 mb-3 sm:mx-5"
						/>
					) : (
						<ul>
							{recentDeployments.map((d) => {
								const info = getServiceInfo(d);
								if (!info) return null;
								const status = (d.status ?? "idle") as DeploymentStatus;
								return (
									<li
										key={d.deploymentId}
										className="flex items-center border-t border-border/50 px-4 text-[13px] transition-colors duration-100 hover:bg-muted/40 sm:px-5"
									>
										<DeploymentThumb
											deploymentId={d.deploymentId}
											rows={previews}
											className="my-1 mr-3"
										/>
										<Link
											{...info.link}
											className="flex min-w-0 flex-1 items-center gap-3 py-2.5"
										>
											<span
												className={`size-1.5 shrink-0 rounded-full ${statusDotClass[status] ?? statusDotClass.idle}`}
												aria-hidden
											/>
											<span className="min-w-0 flex-1 truncate">
												<span className="font-medium">{info.name}</span>
												<span className="ml-2 text-muted-foreground">
													{info.projectName} · {info.environment}
												</span>
											</span>
											<span className="hidden w-36 items-center gap-1.5 truncate text-xs text-muted-foreground @5xl/bento:flex">
												<Server className="size-3 shrink-0" />
												<span className="truncate">{info.serverName}</span>
											</span>
											<span className="hidden w-16 text-xs capitalize text-muted-foreground sm:inline">
												{status === "done" ? "deployed" : status}
											</span>
											<span className="w-24 whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground">
												{formatDistanceToNow(new Date(d.createdAt), {
													addSuffix: true,
												})}
											</span>
										</Link>
										{canReadLogs && (
											<Link
												{...info.link}
												search={{ tab: "logs" }}
												className="py-2.5 pl-3 text-xs text-muted-foreground transition-colors hover:text-foreground"
											>
												Logs
											</Link>
										)}
									</li>
								);
							})}
						</ul>
					)}
				</Tile>

				<Tile
					span={4}
					title="Service health"
					description={plural(attention.length, "service", "services")}
				>
					<div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
						{healthRows
							.filter((row) => row.count > 0)
							.map((row) => (
								<span
									key={row.key}
									className={cn(
										"h-full transition-[width] duration-300",
										row.dot,
									)}
									style={{ width: `${(row.count / healthTotal) * 100}%` }}
								/>
							))}
					</div>
					<ul className="flex flex-col">
						{healthRows.map((row) => (
							<li
								key={row.key}
								className="flex items-center gap-2 py-1.5 text-[13px]"
							>
								<span
									className={cn("size-1.5 rounded-full", row.dot)}
									aria-hidden
								/>
								<span className="flex-1 text-muted-foreground">
									{row.label}
								</span>
								<span className="tabular-nums">{row.count}</span>
							</li>
						))}
					</ul>
					{unhealthy.length > 0 && (
						<div className="flex flex-col gap-1 border-t border-border/60 pt-3">
							<span className="text-xs font-medium text-muted-foreground">
								Needs attention
							</span>
							<ul>
								{unhealthy.slice(0, 5).map((item) => (
									<li key={item.id}>
										<Link
											to={item.href}
											className="-mx-2 flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] transition-colors hover:bg-muted/50"
										>
											<span className="min-w-0 flex-1 truncate font-medium">
												{item.name}
											</span>
											<StatusPill state={item.state} />
										</Link>
									</li>
								))}
							</ul>
						</div>
					)}
				</Tile>

				{latestPreviews.length > 0 && (
					<Tile
						span={12}
						title="Latest previews"
						description="What the last deploys looked like."
					>
						<div className="grid grid-cols-1 gap-3 @xl/bento:grid-cols-2 @5xl/bento:grid-cols-4">
							{latestPreviews.map(({ d, row, info }) =>
								row && info ? (
									<Link
										key={d.deploymentId}
										{...info.link}
										className="group flex min-w-0 flex-col gap-2 rounded-lg"
									>
										<span className="block aspect-[16/10] overflow-hidden rounded-lg border border-border/70 bg-muted">
											<img
												src={previewSrc(row, "desktop-thumb.webp")}
												alt={`${info.name} after its last deploy`}
												loading="lazy"
												decoding="async"
												className="size-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.02] motion-reduce:transition-none"
											/>
										</span>
										<span className="flex min-w-0 items-baseline gap-2 text-[13px]">
											<span className="truncate font-medium">{info.name}</span>
											<span className="ml-auto shrink-0 text-xs text-muted-foreground">
												{formatDistanceToNow(new Date(d.createdAt), {
													addSuffix: true,
												})}
											</span>
										</span>
									</Link>
								) : null,
							)}
						</div>
					</Tile>
				)}
			</Bento>
		</div>
	);
};
