import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { ServerOff } from "lucide-react";
import { lazy, Suspense } from "react";
import { RenameService } from "~/components/abhash/rename/rename-service";
import { DeleteService } from "~/components/dashboard/compose/delete-service";
import { ShowGeneralRedis } from "~/components/dashboard/redis/general/show-general-redis";
import { UpdateRedis } from "~/components/dashboard/redis/update-redis";
import { TransferService } from "~/components/dashboard/shared/transfer-service";
import { RedisIcon } from "~/components/icons/data-tools-icons";
import { AdvanceBreadcrumb } from "~/components/shared/advance-breadcrumb";
import { Bento, EmptyState } from "~/components/shared/layout";
import { ServiceHeader } from "~/components/shared/service-header";
import { Button } from "~/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { UseKeyboardNav } from "~/hooks/use-keyboard-nav";
import { PermissionScope, useScopedPermissions } from "~/hooks/use-permissions";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

// Tabs load on demand: only one is visible, and together they pull in
// the editor, terminal and chart libraries.
const ShowEnvironment = lazy(() =>
	import(
		"~/components/dashboard/application/environment/show-environment"
	).then((m) => ({ default: m.ShowEnvironment })),
);
const ShowDockerLogs = lazy(() =>
	import("~/components/dashboard/application/logs/show").then((m) => ({
		default: m.ShowDockerLogs,
	})),
);
const ContainerFreeMonitoring = lazy(() =>
	import(
		"~/components/dashboard/monitoring/free/container/show-free-container-monitoring"
	).then((m) => ({ default: m.ContainerFreeMonitoring })),
);
const ContainerPaidMonitoring = lazy(() =>
	import(
		"~/components/dashboard/monitoring/paid/container/show-paid-container-monitoring"
	).then((m) => ({ default: m.ContainerPaidMonitoring })),
);
const ShowExternalRedisCredentials = lazy(() =>
	import(
		"~/components/dashboard/redis/general/show-external-redis-credentials"
	).then((m) => ({ default: m.ShowExternalRedisCredentials })),
);
const ShowInternalRedisCredentials = lazy(() =>
	import(
		"~/components/dashboard/redis/general/show-internal-redis-credentials"
	).then((m) => ({ default: m.ShowInternalRedisCredentials })),
);
const ShowDatabaseAdvancedSettings = lazy(() =>
	import("~/components/dashboard/shared/show-database-advanced-settings").then(
		(m) => ({ default: m.ShowDatabaseAdvancedSettings }),
	),
);

const DatabaseScaleTab = lazy(() =>
	import("~/components/abhash/scale/database-scale-tab").then((m) => ({
		default: m.DatabaseScaleTab,
	})),
);

export const Route = createFileRoute(
	"/dashboard/project/$projectId/environment/$environmentId/services/redis/$redisId",
)({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	loader: async ({ context, params }) => {
		const redis = await context.trpc.redis.one
			.fetch({ redisId: params.redisId })
			.catch(() => null);
		if (!redis) {
			throw redirect({ to: "/dashboard/home" });
		}
		await context.trpc.settings.isCloud.prefetch();
		return {
			name: redis.name,
			projectName: redis.environment?.project?.name,
		};
	},
	head: ({ matches, loaderData }) =>
		pageTitle(
			matches,
			`Database: ${loaderData?.name} - ${loaderData?.projectName}`,
		),
	component: ScopedPage,
});

function ScopedPage() {
	const { redisId } = Route.useParams();
	return (
		<PermissionScope scope={{ serviceId: redisId }}>
			<Redis />
		</PermissionScope>
	);
}

function Redis() {
	const { projectId, environmentId, redisId } = Route.useParams();
	const { tab = "general" } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { data } = api.redis.one.useQuery({ redisId });

	const { data: auth } = api.user.get.useQuery();
	const { data: permissions } = useScopedPermissions({ serviceId: redisId });

	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: serverIp } = api.settings.getIp.useQuery();
	const { data: environments } = api.environment.byProjectId.useQuery({
		projectId: data?.environment?.projectId || "",
	});
	const environmentDropdownItems =
		environments?.map((env) => ({
			name: env.name,
			href: `/dashboard/project/${projectId}/environment/${env.environmentId}`,
		})) || [];

	return (
		<div className="pb-10">
			<UseKeyboardNav forPage="redis" />
			<AdvanceBreadcrumb />
			<div className="w-full">
				<div className="flex w-full flex-col">
					<ServiceHeader
						icon={<RedisIcon />}
						name={data?.name}
						description={data?.description}
						appName={data?.appName}
						storedStatus={data?.applicationStatus}
						serverId={data?.serverId}
						server={data?.server}
						logsHref={`/dashboard/project/${projectId}/environment/${environmentId}/services/redis/${redisId}?tab=logs`}
						actions={
							<>
								{permissions?.service.create && (
									<UpdateRedis redisId={redisId} />
								)}
								{permissions?.service.create && (
									<TransferService
										id={redisId}
										type="redis"
										serverId={data?.serverId}
									/>
								)}
								{permissions?.service.create && permissions?.service.delete && (
									<RenameService
										id={redisId}
										type="redis"
										appName={data?.appName}
										name={data?.name}
									/>
								)}
								{permissions?.service.delete && (
									<DeleteService id={redisId} type="redis" />
								)}
							</>
						}
					/>
					<div className="pt-2">
						{data?.server?.serverStatus === "inactive" ? (
							<EmptyState
								icon={ServerOff}
								title={`The server ${data.server.name} is disabled`}
								description="Your current plan doesn't include enough servers. Add servers to your plan to manage this service again."
								action={
									<Button asChild size="sm" variant="outline">
										<Link to="/dashboard/settings/billing">Open billing</Link>
									</Button>
								}
							/>
						) : (
							<Tabs
								value={tab}
								defaultValue="general"
								className="w-full"
								onValueChange={(e) => {
									navigate({ search: { tab: e } });
								}}
							>
								<div className="flex flex-row items-center justify-between w-full gap-4">
									<TabsList>
										<TabsTrigger value="general">General</TabsTrigger>
										{permissions?.envVars.read && (
											<TabsTrigger value="environment">Environment</TabsTrigger>
										)}
										{permissions?.logs.read && (
											<TabsTrigger value="logs">Logs</TabsTrigger>
										)}
										{permissions?.monitoring.read &&
											((data?.serverId && isCloud) || !data?.server) && (
												<TabsTrigger value="monitoring">Monitoring</TabsTrigger>
											)}
										{permissions?.service.create && (
											<TabsTrigger value="scale">Scale</TabsTrigger>
										)}
										{permissions?.service.create && (
											<TabsTrigger value="advanced">Advanced</TabsTrigger>
										)}
									</TabsList>
								</div>
								<Suspense fallback={null}>
									<TabsContent value="general">
										<div className="pt-2.5">
											<Bento>
												<ShowGeneralRedis redisId={redisId} span={7} />
												<ShowExternalRedisCredentials
													redisId={redisId}
													span={5}
												/>
												<ShowInternalRedisCredentials
													redisId={redisId}
													span={12}
												/>
											</Bento>
										</div>
									</TabsContent>
									{permissions?.envVars.read && (
										<TabsContent value="environment">
											<div className="flex flex-col gap-4 pt-2.5">
												<ShowEnvironment id={redisId} type="redis" />
											</div>
										</TabsContent>
									)}
									{permissions?.monitoring.read && (
										<TabsContent value="monitoring">
											<div className="pt-2.5">
												<div className="flex flex-col gap-4">
													{data?.serverId && isCloud ? (
														<ContainerPaidMonitoring
															appName={data?.appName || ""}
															baseUrl={`${data?.serverId ? `http://${data?.server?.ipAddress}:${data?.server?.metricsConfig?.server?.port}` : "http://localhost:4500"}`}
															token={
																data?.server?.metricsConfig?.server?.token || ""
															}
														/>
													) : (
														<>
															{/* {monitoring?.enabledFeatures && (
															<div className="flex flex-row w-fit p-4 rounded-lg items-center gap-2 bg-muted/40">
																<Label className="text-muted-foreground">
																	Change Monitoring
																</Label>
																<Switch
																	checked={toggleMonitoring}
																	onCheckedChange={setToggleMonitoring}
																/>
															</div>
														)}
														
														{toggleMonitoring ? (
															<ContainerPaidMonitoring
																appName={data?.appName || ""}
																baseUrl={`http://${monitoring?.serverIp}:${monitoring?.metricsConfig?.server?.port}`}
																token={
																	monitoring?.metricsConfig?.server?.token || ""
																}
															/>
														) : (
															<div> */}
															<ContainerFreeMonitoring
																appName={data?.appName || ""}
																serviceId={data?.redisId}
															/>
															{/* </div> */}
															{/* )} */}
														</>
													)}
												</div>
											</div>
										</TabsContent>
									)}
									{permissions?.logs.read && (
										<TabsContent value="logs">
											<div className="flex flex-col gap-4  pt-2.5">
												<ShowDockerLogs
													serverId={data?.serverId || ""}
													appName={data?.appName || ""}
													serviceId={data?.redisId}
												/>
											</div>
										</TabsContent>
									)}
									{permissions?.service.create && (
										<TabsContent value="scale">
											<div className="pt-2.5">
												<DatabaseScaleTab
													engine="redis"
													databaseId={redisId}
													serverId={data?.serverId}
													name={data?.name}
												/>
											</div>
										</TabsContent>
									)}
									{permissions?.service.create && (
										<TabsContent value="advanced">
											<div className="flex flex-col gap-4 pt-2.5">
												<ShowDatabaseAdvancedSettings
													id={redisId}
													type="redis"
												/>
											</div>
										</TabsContent>
									)}
								</Suspense>
							</Tabs>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
