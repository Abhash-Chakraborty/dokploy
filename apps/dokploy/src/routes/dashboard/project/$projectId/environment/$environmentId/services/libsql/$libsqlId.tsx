import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { ServerOff } from "lucide-react";
import { lazy, Suspense } from "react";
import { DeleteService } from "~/components/dashboard/compose/delete-service";
import { ShowGeneralLibsql } from "~/components/dashboard/libsql/general/show-general-libsql";
import { UpdateLibsql } from "~/components/dashboard/libsql/update-libsql";
import { TransferService } from "~/components/dashboard/shared/transfer-service";
import { LibsqlIcon } from "~/components/icons/data-tools-icons";
import { AdvanceBreadcrumb } from "~/components/shared/advance-breadcrumb";
import { ServiceHeader } from "~/components/shared/service-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { UseKeyboardNav } from "~/hooks/use-keyboard-nav";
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
const ShowBackups = lazy(() =>
	import("~/components/dashboard/database/backups/show-backups").then((m) => ({
		default: m.ShowBackups,
	})),
);
const ShowExternalLibsqlCredentials = lazy(() =>
	import(
		"~/components/dashboard/libsql/general/show-external-libsql-credentials"
	).then((m) => ({ default: m.ShowExternalLibsqlCredentials })),
);
const ShowInternalLibsqlCredentials = lazy(() =>
	import(
		"~/components/dashboard/libsql/general/show-internal-libsql-credentials"
	).then((m) => ({ default: m.ShowInternalLibsqlCredentials })),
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
const ShowDatabaseAdvancedSettings = lazy(() =>
	import("~/components/dashboard/shared/show-database-advanced-settings").then(
		(m) => ({ default: m.ShowDatabaseAdvancedSettings }),
	),
);

export const Route = createFileRoute(
	"/dashboard/project/$projectId/environment/$environmentId/services/libsql/$libsqlId",
)({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	loader: async ({ context, params }) => {
		const libsql = await context.trpc.libsql.one
			.fetch({ libsqlId: params.libsqlId })
			.catch(() => null);
		if (!libsql) {
			throw redirect({ to: "/dashboard/home" });
		}
		await context.trpc.settings.isCloud.prefetch();
		return {
			name: libsql.name,
			projectName: libsql.environment?.project?.name,
		};
	},
	head: ({ matches, loaderData }) =>
		pageTitle(
			matches,
			`Database: ${loaderData?.name} - ${loaderData?.projectName}`,
		),
	component: Libsql,
});

function Libsql() {
	const { projectId, environmentId, libsqlId } = Route.useParams();
	const { tab = "general" } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { data } = api.libsql.one.useQuery({ libsqlId });
	const { data: auth } = api.user.get.useQuery();

	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: serverIp } = api.settings.getIp.useQuery();

	return (
		<div className="pb-10">
			<UseKeyboardNav forPage="libsql" />
			<AdvanceBreadcrumb />

			<div className="flex flex-col gap-4">
				<div className="flex w-full flex-col">
					<ServiceHeader
						icon={<LibsqlIcon />}
						name={data?.name}
						description={data?.description}
						appName={data?.appName}
						storedStatus={data?.applicationStatus}
						serverId={data?.serverId}
						server={data?.server}
						logsHref={`/dashboard/project/${projectId}/environment/${environmentId}/services/libsql/${libsqlId}?tab=logs`}
						actions={
							<>
								<UpdateLibsql libsqlId={libsqlId} />
								{(auth?.role === "owner" || auth?.canCreateServices) && (
									<TransferService
										id={libsqlId}
										type="libsql"
										serverId={data?.serverId}
									/>
								)}
								{(auth?.role === "owner" || auth?.canDeleteServices) && (
									<DeleteService id={libsqlId} type="libsql" />
								)}
							</>
						}
					/>
					<div className="pt-2">
						{data?.server?.serverStatus === "inactive" ? (
							<div className="flex h-[55vh] py-10">
								<div className="max-w-3xl mx-auto flex flex-col items-center justify-center self-center gap-3">
									<ServerOff className="size-10 text-muted-foreground self-center" />
									<span className="text-center text-base text-muted-foreground">
										This service is hosted on the server {data.server.name}, but
										this server has been disabled because your current plan
										doesn't include enough servers. Please purchase more servers
										to regain access to this application.
									</span>
									<span className="text-center text-base text-muted-foreground">
										Go to{" "}
										<Link
											to="/dashboard/settings/billing"
											className="text-primary"
										>
											Billing
										</Link>
									</span>
								</div>
							</div>
						) : (
							<Tabs
								value={tab}
								defaultValue="general"
								className="w-full"
								onValueChange={(e) => {
									navigate({ search: { tab: e } });
								}}
							>
								<div className="flex flex-row items-center justify-between w-full gap-4 overflow-x-auto">
									<TabsList>
										<TabsTrigger value="general">General</TabsTrigger>
										<TabsTrigger value="environment">Environment</TabsTrigger>
										<TabsTrigger value="logs">Logs</TabsTrigger>
										{((data?.serverId && isCloud) || !data?.server) && (
											<TabsTrigger value="monitoring">Monitoring</TabsTrigger>
										)}
										<TabsTrigger value="backups">Backups</TabsTrigger>
										<TabsTrigger value="advanced">Advanced</TabsTrigger>
									</TabsList>
								</div>
								<Suspense fallback={null}>
									<TabsContent value="general">
										<div className="flex flex-col gap-4 pt-2.5">
											<ShowGeneralLibsql libsqlId={libsqlId} />
											<ShowInternalLibsqlCredentials libsqlId={libsqlId} />
											<ShowExternalLibsqlCredentials libsqlId={libsqlId} />
										</div>
									</TabsContent>
									<TabsContent value="environment">
										<div className="flex flex-col gap-4 pt-2.5">
											<ShowEnvironment id={libsqlId} type="libsql" />
										</div>
									</TabsContent>
									<TabsContent value="monitoring">
										<div className="pt-2.5">
											<div className="flex flex-col gap-4 rounded-lg p-6 bg-muted/40">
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
															serviceId={data?.libsqlId}
														/>
														{/* </div> */}
														{/* )} */}
													</>
												)}
											</div>
										</div>
									</TabsContent>
									<TabsContent value="logs">
										<div className="flex flex-col gap-4  pt-2.5">
											<ShowDockerLogs
												serverId={data?.serverId || ""}
												appName={data?.appName || ""}
												serviceId={data?.libsqlId}
											/>
										</div>
									</TabsContent>
									<TabsContent value="backups">
										<div className="flex flex-col gap-4 pt-2.5">
											<ShowBackups
												id={libsqlId}
												databaseType="libsql"
												backupType="database"
											/>
										</div>
									</TabsContent>
									<TabsContent value="advanced">
										<div className="flex flex-col gap-4 pt-2.5">
											<ShowDatabaseAdvancedSettings
												id={libsqlId}
												type="libsql"
											/>
										</div>
									</TabsContent>
								</Suspense>
							</Tabs>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
