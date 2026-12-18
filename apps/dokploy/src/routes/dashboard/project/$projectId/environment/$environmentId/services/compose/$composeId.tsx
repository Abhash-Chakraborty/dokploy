import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { ServerOff } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { CiDeployCard } from "~/components/abhash/ci/ci-deploy";
import { ServiceCiCard } from "~/components/abhash/ci/ci-service";
import { PreviewSettings } from "~/components/abhash/previews/preview-settings";
import { ServicePreview } from "~/components/abhash/previews/service-preview";
import { RenameService } from "~/components/abhash/rename/rename-service";
import { ShowIconSettings } from "~/components/dashboard/application/icon/show-icon-settings";
import { AddCommandCompose } from "~/components/dashboard/compose/advanced/add-command";
import { IsolatedDeploymentTab } from "~/components/dashboard/compose/advanced/add-isolation";
import { FreshVolumes } from "~/components/dashboard/compose/advanced/fresh-volumes";
import { ComposeServiceActions } from "~/components/dashboard/compose/containers/compose-service-actions";
import { DeleteService } from "~/components/dashboard/compose/delete-service";
import { ShowGeneralCompose } from "~/components/dashboard/compose/general/show";
import { UpdateCompose } from "~/components/dashboard/compose/update-compose";
import { AssignComposeNetworks } from "~/components/dashboard/networks/assign-compose-networks";
import { TabSkeleton } from "~/components/dashboard/shared/service-skeletons";
import { TransferService } from "~/components/dashboard/shared/transfer-service";
import { AdvanceBreadcrumb } from "~/components/shared/advance-breadcrumb";
import { Bento, EmptyState } from "~/components/shared/layout";
import { StatusPill, storedState } from "~/components/shared/live-status";
import { ServiceHeader } from "~/components/shared/service-header";
import { Button } from "~/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { UseKeyboardNav } from "~/hooks/use-keyboard-nav";
import { PermissionScope, useScopedPermissions } from "~/hooks/use-permissions";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

// Tabs load on demand: only one is visible, and together they pull in
// the editor, terminal and chart libraries.
const ShowImport = lazy(() =>
	import("~/components/dashboard/application/advanced/import/show-import").then(
		(m) => ({ default: m.ShowImport }),
	),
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
const ComposeDomainSuggestions = lazy(() =>
	import("~/components/abhash/compose-help/compose-domain-suggestions").then(
		(m) => ({ default: m.ComposeDomainSuggestions }),
	),
);
const ComposeEnvHelper = lazy(() =>
	import("~/components/abhash/compose-help/compose-env-helper").then((m) => ({
		default: m.ComposeEnvHelper,
	})),
);
const HardcodedKeysCard = lazy(() =>
	import("~/components/abhash/hardcoded-keys/hardcoded-keys-card").then(
		(m) => ({ default: m.HardcodedKeysCard }),
	),
);
const ShowEnvironment = lazy(() =>
	import(
		"~/components/dashboard/application/environment/show-environment"
	).then((m) => ({ default: m.ShowEnvironment })),
);
const ShowPatches = lazy(() =>
	import("~/components/dashboard/application/patches/show-patches").then(
		(m) => ({ default: m.ShowPatches }),
	),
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
const ShowComposeContainers = lazy(() =>
	import(
		"~/components/dashboard/compose/containers/show-compose-containers"
	).then((m) => ({ default: m.ShowComposeContainers })),
);
const ShowDockerLogsCompose = lazy(() =>
	import("~/components/dashboard/compose/logs/show").then((m) => ({
		default: m.ShowDockerLogsCompose,
	})),
);
const ShowDockerLogsStack = lazy(() =>
	import("~/components/dashboard/compose/logs/show-stack").then((m) => ({
		default: m.ShowDockerLogsStack,
	})),
);
const ShowBackups = lazy(() =>
	import("~/components/dashboard/database/backups/show-backups").then((m) => ({
		default: m.ShowBackups,
	})),
);
const ComposeFreeMonitoring = lazy(() =>
	import(
		"~/components/dashboard/monitoring/free/container/show-free-compose-monitoring"
	).then((m) => ({ default: m.ComposeFreeMonitoring })),
);
const ComposePaidMonitoring = lazy(() =>
	import(
		"~/components/dashboard/monitoring/paid/container/show-paid-compose-monitoring"
	).then((m) => ({ default: m.ComposePaidMonitoring })),
);

export const Route = createFileRoute(
	"/dashboard/project/$projectId/environment/$environmentId/services/compose/$composeId",
)({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	loader: async ({ context, params }) => {
		const compose = await context.trpc.compose.one
			.fetch({ composeId: params.composeId })
			.catch(() => null);
		if (!compose) {
			throw redirect({ to: "/dashboard/home" });
		}
		await context.trpc.settings.isCloud.prefetch();
		return {
			name: compose.name,
			projectName: compose.environment?.project?.name,
		};
	},
	head: ({ matches, loaderData }) =>
		pageTitle(
			matches,
			`Compose: ${loaderData?.name} - ${loaderData?.projectName}`,
		),
	component: ScopedPage,
});

function ScopedPage() {
	const { composeId } = Route.useParams();
	return (
		<PermissionScope scope={{ serviceId: composeId }}>
			<Service />
		</PermissionScope>
	);
}

function Service() {
	const { projectId, environmentId, composeId } = Route.useParams();
	const { tab: requestedTab = "general" } = Route.useSearch();
	// Volume backups live on the Backups tab now; old links still land there.
	const tab = requestedTab === "volumeBackups" ? "backups" : requestedTab;
	const navigate = useNavigate({ from: Route.fullPath });
	// Bumped when the Compose helper saves variables, so the editor reloads them.
	const [envVersion, setEnvVersion] = useState(0);

	const { data } = api.compose.one.useQuery({ composeId });

	const { data: auth } = api.user.get.useQuery();
	const { data: permissions } = useScopedPermissions({ serviceId: composeId });
	const { data: isCloud } = api.settings.isCloud.useQuery();
	// Mirrors FreshVolumes' own guard, so the previews tile fills the row when it is alone.
	const freshVolumesShown =
		!!permissions?.deployment.create && data?.composeType === "docker-compose";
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
			<UseKeyboardNav forPage="compose" />
			<AdvanceBreadcrumb />
			<div className="w-full">
				<div className="flex w-full flex-col">
					<div className="flex flex-col gap-4">
						<ServiceHeader
							icon={
								<ShowIconSettings
									serviceId={composeId}
									serviceType="compose"
									icon={data?.icon}
								/>
							}
							name={data?.name}
							description={data?.description}
							appName={data?.appName}
							storedStatus={data?.composeStatus}
							status={<StatusPill state={storedState(data?.composeStatus)} />}
							serverId={data?.serverId}
							server={data?.server}
							logsHref={`/dashboard/project/${projectId}/environment/${environmentId}/services/compose/${composeId}?tab=logs`}
							queue={{ serviceType: "compose", serviceId: composeId }}
							actions={
								<>
									{permissions?.service.create && (
										<UpdateCompose composeId={composeId} />
									)}

									{permissions?.service.create && (
										<TransferService
											id={composeId}
											type="compose"
											serverId={data?.serverId}
										/>
									)}
									{permissions?.service.create &&
										permissions?.service.delete && (
											<RenameService
												id={composeId}
												type="compose"
												appName={data?.appName}
												name={data?.name}
											/>
										)}
									{permissions?.service.delete && (
										<DeleteService id={composeId} type="compose" />
									)}
								</>
							}
						/>
					</div>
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
								<div className="flex flex-row items-center w-full">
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
										{permissions?.service.read && (
											<TabsTrigger value="containers">Containers</TabsTrigger>
										)}
										{(permissions?.backup.read ||
											permissions?.volumeBackup.read) && (
											<TabsTrigger value="backups">Backups</TabsTrigger>
										)}
										{permissions?.schedule.read && (
											<TabsTrigger value="schedules">Schedules</TabsTrigger>
										)}
										{permissions?.logs.read && (
											<TabsTrigger value="logs">Logs</TabsTrigger>
										)}
										{data?.sourceType !== "raw" && (
											<TabsTrigger value="patches">Patches</TabsTrigger>
										)}
										{permissions?.monitoring.read &&
											((data?.serverId && isCloud) || !data?.server) && (
												<TabsTrigger value="monitoring">Monitoring</TabsTrigger>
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
												<ServicePreview
													serviceId={composeId}
													type="compose"
													name={data?.name}
													icon={data?.icon}
													status={data?.composeStatus}
												/>
											)}
											<ShowGeneralCompose composeId={composeId} />
											{permissions?.deployment.read &&
												data?.sourceType === "github" &&
												data.repository && (
													<ServiceCiCard type="compose" id={composeId} />
												)}
										</Bento>
									</TabsContent>
									{permissions?.envVars.read && (
										<TabsContent value="environment">
											<div className="flex flex-col gap-4 pt-2.5">
												<ShowEnvironment
													key={envVersion}
													id={composeId}
													type="compose"
												/>
												<ComposeEnvHelper
													composeId={composeId}
													onAdded={() => setEnvVersion((v) => v + 1)}
												/>
												<HardcodedKeysCard
													serviceType="compose"
													serviceId={composeId}
												/>
											</div>
										</TabsContent>
									)}
									{(permissions?.backup.read ||
										permissions?.volumeBackup.read) && (
										<TabsContent value="backups">
											<div className="flex flex-col gap-10 pt-2.5">
												{permissions?.backup.read && (
													<ShowBackups id={composeId} backupType="compose" />
												)}
												{permissions?.volumeBackup.read && (
													<ShowVolumeBackups
														id={composeId}
														type="compose"
														serverId={data?.serverId || ""}
													/>
												)}
											</div>
										</TabsContent>
									)}

									{permissions?.schedule.read && (
										<TabsContent value="schedules">
											<div className="flex flex-col gap-4 pt-2.5">
												<ShowSchedules id={composeId} scheduleType="compose" />
											</div>
										</TabsContent>
									)}
									{permissions?.service.read && (
										<TabsContent value="containers">
											<div className="flex flex-col gap-4 pt-2.5">
												<ComposeServiceActions
													composeId={composeId}
													appType={data?.composeType || "docker-compose"}
												/>
												<ShowComposeContainers
													serverId={data?.serverId || undefined}
													appName={data?.appName || ""}
													appType={data?.composeType || "docker-compose"}
													serviceId={data?.composeId}
												/>
											</div>
										</TabsContent>
									)}

									{permissions?.monitoring.read && (
										<TabsContent value="monitoring">
											<div className="pt-2.5">
												<div className="flex flex-col gap-4">
													{data?.serverId && isCloud ? (
														<ComposePaidMonitoring
															serverId={data?.serverId || ""}
															baseUrl={`${data?.serverId ? `http://${data?.server?.ipAddress}:${data?.server?.metricsConfig?.server?.port}` : "http://localhost:4500"}`}
															appName={data?.appName || ""}
															token={
																data?.server?.metricsConfig?.server?.token || ""
															}
															appType={data?.composeType || "docker-compose"}
														/>
													) : (
														<>
															{/* {monitoring?.enabledFeatures &&
															isCloud &&
															data?.serverId && (
																<div className="flex flex-row w-fit p-4 rounded-lg items-center gap-2 m-4 bg-muted/40">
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
															<ComposePaidMonitoring
																appName={data?.appName || ""}
																baseUrl={`http://${monitoring?.serverIp}:${monitoring?.metricsConfig?.server?.port}`}
																token={
																	monitoring?.metricsConfig?.server?.token || ""
																}
																appType={data?.composeType || "docker-compose"}
															/>
														) : ( */}
															{/* <div> */}
															<ComposeFreeMonitoring
																serverId={data?.serverId || ""}
																appName={data?.appName || ""}
																appType={data?.composeType || "docker-compose"}
																serviceId={data?.composeId}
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
											<div className="flex flex-col gap-4 pt-2.5">
												{data?.composeType === "docker-compose" ? (
													<ShowDockerLogsCompose
														serverId={data?.serverId || ""}
														appName={data?.appName || ""}
														appType={data?.composeType || "docker-compose"}
														serviceId={data?.composeId}
													/>
												) : (
													<ShowDockerLogsStack
														serverId={data?.serverId || ""}
														appName={data?.appName || ""}
														serviceId={data?.composeId}
													/>
												)}
											</div>
										</TabsContent>
									)}

									{permissions?.deployment.read && (
										<TabsContent value="deployments" className="w-full pt-2.5">
											<div className="flex flex-col gap-4">
												<CiDeployCard
													serviceType="compose"
													serviceId={composeId}
												/>
												<ShowDeployments
													id={composeId}
													type="compose"
													serverId={data?.serverId || ""}
													refreshToken={data?.refreshToken || ""}
												/>
											</div>
										</TabsContent>
									)}

									{permissions?.domain.read && (
										<TabsContent value="domains">
											<div className="flex flex-col gap-4 pt-2.5">
												<ShowDomains id={composeId} type="compose" />
												<ComposeDomainSuggestions composeId={composeId} />
											</div>
										</TabsContent>
									)}

									<TabsContent value="patches" className="w-full">
										<div className="flex flex-col gap-4 pt-2.5">
											<ShowPatches id={composeId} type="compose" />
										</div>
									</TabsContent>

									{permissions?.service.create && (
										<TabsContent value="advanced">
											<Bento className="pt-2.5">
												<AddCommandCompose composeId={composeId} />
												<IsolatedDeploymentTab composeId={composeId} />
												<FreshVolumes composeId={composeId} />
												<PreviewSettings
													serviceId={composeId}
													span={freshVolumesShown ? 6 : 12}
												/>
												<ShowVolumes id={composeId} type="compose" />
												<AssignComposeNetworks composeId={composeId} />
												<ShowImport composeId={composeId} />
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
