import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { ServerOff } from "lucide-react";
import { lazy, Suspense } from "react";
import { BlueGreenProgress } from "~/components/abhash/blue-green/blue-green-progress";
import { CiDeployCard } from "~/components/abhash/ci/ci-deploy";
import { ServiceCiCard } from "~/components/abhash/ci/ci-service";
import { PreviewSettings } from "~/components/abhash/previews/preview-settings";
import { ServicePreview } from "~/components/abhash/previews/service-preview";
import { RenameService } from "~/components/abhash/rename/rename-service";
import { ShowHighAvailability } from "~/components/dashboard/application/advanced/cluster/show-high-availability";
import { AddCommand } from "~/components/dashboard/application/advanced/general/add-command";
import { ShowGeneralApplication } from "~/components/dashboard/application/general/show";
import { ShowIconSettings } from "~/components/dashboard/application/icon/show-icon-settings";
import { RolloutStatus } from "~/components/dashboard/application/rollout-status";
import { UpdateApplication } from "~/components/dashboard/application/update-application";
import { DeleteService } from "~/components/dashboard/compose/delete-service";
import { AssignNetworks } from "~/components/dashboard/networks/assign-networks";
import { TabSkeleton } from "~/components/dashboard/shared/service-skeletons";
import { TransferService } from "~/components/dashboard/shared/transfer-service";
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
const ShowClusterSettings = lazy(() =>
	import(
		"~/components/dashboard/application/advanced/cluster/show-cluster-settings"
	).then((m) => ({ default: m.ShowClusterSettings })),
);
const BlueGreenSettings = lazy(() =>
	import("~/components/abhash/blue-green/blue-green-settings").then((m) => ({
		default: m.BlueGreenSettings,
	})),
);
const ShowPorts = lazy(() =>
	import("~/components/dashboard/application/advanced/ports/show-port").then(
		(m) => ({ default: m.ShowPorts }),
	),
);
const ShowRedirects = lazy(() =>
	import(
		"~/components/dashboard/application/advanced/redirects/show-redirects"
	).then((m) => ({ default: m.ShowRedirects })),
);
const ShowSecurity = lazy(() =>
	import(
		"~/components/dashboard/application/advanced/security/show-security"
	).then((m) => ({ default: m.ShowSecurity })),
);
const ShowBuildServer = lazy(() =>
	import("~/components/dashboard/application/advanced/show-build-server").then(
		(m) => ({ default: m.ShowBuildServer }),
	),
);
const ShowResources = lazy(() =>
	import("~/components/dashboard/application/advanced/show-resources").then(
		(m) => ({ default: m.ShowResources }),
	),
);
const ShowTraefikConfig = lazy(() =>
	import(
		"~/components/dashboard/application/advanced/traefik/show-traefik-config"
	).then((m) => ({ default: m.ShowTraefikConfig })),
);
const ShowVolumes = lazy(() =>
	import(
		"~/components/dashboard/application/advanced/volumes/show-volumes"
	).then((m) => ({ default: m.ShowVolumes })),
);
const ShowDeployments = lazy(() =>
	import(
		"~/components/dashboard/application/deployments/show-deployments"
	).then((m) => ({ default: m.ShowDeployments })),
);
const ShowDomains = lazy(() =>
	import("~/components/dashboard/application/domains/show-domains").then(
		(m) => ({ default: m.ShowDomains }),
	),
);
const HardcodedKeysCard = lazy(() =>
	import("~/components/abhash/hardcoded-keys/hardcoded-keys-card").then(
		(m) => ({ default: m.HardcodedKeysCard }),
	),
);
const ShowEnvironment = lazy(() =>
	import("~/components/dashboard/application/environment/show").then((m) => ({
		default: m.ShowEnvironment,
	})),
);
const ShowDockerLogs = lazy(() =>
	import("~/components/dashboard/application/logs/show").then((m) => ({
		default: m.ShowDockerLogs,
	})),
);
const ShowPatches = lazy(() =>
	import("~/components/dashboard/application/patches/show-patches").then(
		(m) => ({ default: m.ShowPatches }),
	),
);
const ShowPreviewDeployments = lazy(() =>
	import(
		"~/components/dashboard/application/preview-deployments/show-preview-deployments"
	).then((m) => ({ default: m.ShowPreviewDeployments })),
);
const ShowSchedules = lazy(() =>
	import("~/components/dashboard/application/schedules/show-schedules").then(
		(m) => ({ default: m.ShowSchedules }),
	),
);
const ShowVolumeBackups = lazy(() =>
	import(
		"~/components/dashboard/application/volume-backups/show-volume-backups"
	).then((m) => ({ default: m.ShowVolumeBackups })),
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

const AppScaleTab = lazy(() =>
	import("~/components/abhash/scale/app-scale-tab").then((m) => ({
		default: m.AppScaleTab,
	})),
);

export const Route = createFileRoute(
	"/dashboard/project/$projectId/environment/$environmentId/services/application/$applicationId",
)({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	loader: async ({ context, params }) => {
		const application = await context.trpc.application.one
			.fetch({ applicationId: params.applicationId })
			.catch(() => null);
		if (!application) {
			throw redirect({ to: "/dashboard/home" });
		}
		await context.trpc.settings.isCloud.prefetch();
		return {
			name: application.name,
			projectName: application.environment?.project?.name,
		};
	},
	head: ({ matches, loaderData }) =>
		pageTitle(
			matches,
			`Application: ${loaderData?.name} - ${loaderData?.projectName}`,
		),
	component: ScopedPage,
});

function ScopedPage() {
	const { applicationId } = Route.useParams();
	return (
		<PermissionScope scope={{ serviceId: applicationId }}>
			<Service />
		</PermissionScope>
	);
}

function Service() {
	const { projectId, environmentId, applicationId } = Route.useParams();
	const { tab = "general" } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });

	const { data } = api.application.one.useQuery(
		{ applicationId },
		{
			refetchInterval: 5000,
		},
	);

	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: serverIp } = api.settings.getIp.useQuery();
	const { data: auth } = api.user.get.useQuery();
	const { data: permissions } = useScopedPermissions({
		serviceId: applicationId,
	});

	const { data: environments } = api.environment.byProjectId.useQuery({
		projectId: data?.environment?.project?.projectId || "",
	});
	const environmentDropdownItems =
		environments?.map((env) => ({
			name: env.name,
			href: `/dashboard/project/${projectId}/environment/${env.environmentId}`,
		})) || [];

	return (
		<div className="pb-10">
			<UseKeyboardNav forPage="application" />
			<AdvanceBreadcrumb />
			<div className="w-full">
				<div className="flex w-full flex-col">
					<ServiceHeader
						icon={
							<ShowIconSettings
								serviceId={applicationId}
								serviceType="application"
								icon={data?.icon}
							/>
						}
						name={data?.name}
						description={data?.description}
						appName={data?.appName}
						storedStatus={data?.applicationStatus}
						serverId={data?.serverId}
						server={data?.server}
						logsHref={`/dashboard/project/${projectId}/environment/${environmentId}/services/application/${applicationId}?tab=logs`}
						queue={{ serviceType: "application", serviceId: applicationId }}
						actions={
							<>
								{permissions?.service.create && (
									<UpdateApplication applicationId={applicationId} />
								)}
								{permissions?.service.create && (
									<TransferService
										id={applicationId}
										type="application"
										serverId={data?.serverId}
									/>
								)}
								{permissions?.service.create && permissions?.service.delete && (
									<RenameService
										id={applicationId}
										type="application"
										appName={data?.appName}
										name={data?.name}
									/>
								)}
								{permissions?.service.delete && (
									<DeleteService id={applicationId} type="application" />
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
								<div className="flex flex-row items-center justify-between w-full">
									<TabsList>
										<TabsTrigger value="general">General</TabsTrigger>
										{permissions?.envVars.read && (
											<TabsTrigger value="environment">Environment</TabsTrigger>
										)}
										{permissions?.domain.read && (
											<TabsTrigger value="domains">Domains</TabsTrigger>
										)}
										{permissions?.deployment.read && (
											<TabsTrigger value="deployments">Deployments</TabsTrigger>
										)}
										{permissions?.deployment.read && (
											<TabsTrigger value="preview-deployments">
												Preview deployments
											</TabsTrigger>
										)}
										{permissions?.schedule.read && (
											<TabsTrigger value="schedules">Schedules</TabsTrigger>
										)}
										{permissions?.volumeBackup.read && (
											<TabsTrigger value="volume-backups">Backups</TabsTrigger>
										)}
										{permissions?.logs.read && (
											<TabsTrigger value="logs">Logs</TabsTrigger>
										)}
										{data?.sourceType !== "docker" && (
											<TabsTrigger value="patches">Patches</TabsTrigger>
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
								<Suspense fallback={<TabSkeleton />}>
									<TabsContent value="general">
										<Bento className="pt-2.5">
											{permissions?.deployment.read && (
												<BlueGreenProgress applicationId={applicationId} />
											)}
											{permissions?.deployment.read && (
												<ServicePreview
													serviceId={applicationId}
													type="application"
													name={data?.name}
													icon={data?.icon}
													status={data?.applicationStatus}
												/>
											)}
											<ShowGeneralApplication applicationId={applicationId} />
											{permissions?.deployment.read &&
												data?.sourceType === "github" &&
												data.repository && (
													<ServiceCiCard
														type="application"
														id={applicationId}
													/>
												)}
										</Bento>
									</TabsContent>
									{permissions?.envVars.read && (
										<TabsContent value="environment">
											<div className="flex flex-col gap-4 pt-2.5">
												<ShowEnvironment applicationId={applicationId} />
												<HardcodedKeysCard
													serviceType="application"
													serviceId={applicationId}
												/>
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
															{/* {monitoring?.enabledFeatures &&
															isCloud &&
															data?.serverId && (
																<div className="flex flex-row w-fit p-4 rounded-lg items-center gap-2 bg-muted/40">
																	<Label className="text-muted-foreground">
																		Change Monitoring
																	</Label>
																	<Switch
																		checked={toggleMonitoring}
																		onCheckedChange={setToggleMonitoring}
																	/>
																</div>
															)} */}

															{/* {toggleMonitoring ? (
															<ContainerPaidMonitoring
																appName={data?.appName || ""}
																baseUrl={`http://${monitoring?.serverIp}:${monitoring?.metricsConfig?.server?.port}`}
																token={
																	monitoring?.metricsConfig?.server?.token || ""
																}
															/>
														) : ( */}
															<div>
																<ContainerFreeMonitoring
																	appName={data?.appName || ""}
																	serviceId={data?.applicationId}
																/>
															</div>
															{/* )} */}
														</>
													)}
												</div>
											</div>
										</TabsContent>
									)}

									{permissions?.logs.read && (
										<TabsContent value="logs">
											<div className="flex flex-col gap-4 pt-2.5">
												<ShowDockerLogs
													appName={data?.appName || ""}
													serverId={data?.serverId || ""}
													serviceId={data?.applicationId}
												/>
											</div>
										</TabsContent>
									)}
									{permissions?.schedule.read && (
										<TabsContent value="schedules">
											<div className="flex flex-col gap-4 pt-2.5">
												<ShowSchedules
													id={applicationId}
													scheduleType="application"
												/>
											</div>
										</TabsContent>
									)}
									{permissions?.deployment.read && (
										<TabsContent value="deployments" className="w-full pt-2.5">
											<div className="flex flex-col gap-4">
												<CiDeployCard
													serviceType="application"
													serviceId={applicationId}
												/>
												<RolloutStatus applicationId={applicationId} />
												<ShowDeployments
													id={applicationId}
													type="application"
													serverId={data?.serverId || ""}
													refreshToken={data?.refreshToken || ""}
												/>
											</div>
										</TabsContent>
									)}
									{permissions?.volumeBackup.read && (
										<TabsContent
											value="volume-backups"
											className="w-full pt-2.5"
										>
											<div className="flex flex-col gap-4">
												<ShowVolumeBackups
													id={applicationId}
													type="application"
													serverId={data?.serverId || ""}
												/>
											</div>
										</TabsContent>
									)}
									{permissions?.deployment.read && (
										<TabsContent value="preview-deployments" className="w-full">
											<div className="flex flex-col gap-4 pt-2.5">
												<ShowPreviewDeployments applicationId={applicationId} />
											</div>
										</TabsContent>
									)}
									{permissions?.domain.read && (
										<TabsContent value="domains" className="w-full">
											<div className="flex flex-col gap-4 pt-2.5">
												<ShowDomains id={applicationId} type="application" />
											</div>
										</TabsContent>
									)}
									<TabsContent value="patches" className="w-full">
										<div className="flex flex-col gap-4 pt-2.5">
											<ShowPatches id={applicationId} type="application" />
										</div>
									</TabsContent>
									{permissions?.service.create && (
										<TabsContent value="scale">
											<div className="pt-2.5">
												<AppScaleTab applicationId={applicationId} />
											</div>
										</TabsContent>
									)}
									{permissions?.service.create && (
										<TabsContent value="advanced">
											<Bento className="pt-2.5">
												<AddCommand applicationId={applicationId} />
												<ShowResources id={applicationId} type="application" />
												<ShowBuildServer applicationId={applicationId} />
												<ShowHighAvailability applicationId={applicationId} />
												<BlueGreenSettings applicationId={applicationId} />
												<ShowClusterSettings
													id={applicationId}
													type="application"
												/>
												<PreviewSettings serviceId={applicationId} />
												<ShowVolumes id={applicationId} type="application" />
												<AssignNetworks id={applicationId} type="application" />
												<ShowPorts applicationId={applicationId} />
												<ShowRedirects applicationId={applicationId} />
												<ShowSecurity applicationId={applicationId} />
												<ShowTraefikConfig applicationId={applicationId} />
											</Bento>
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
