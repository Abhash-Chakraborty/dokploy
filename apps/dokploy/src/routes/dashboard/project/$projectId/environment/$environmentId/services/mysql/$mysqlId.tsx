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
import { ShowGeneralMysql } from "~/components/dashboard/mysql/general/show-general-mysql";
import { UpdateMysql } from "~/components/dashboard/mysql/update-mysql";
import { TransferService } from "~/components/dashboard/shared/transfer-service";
import { MysqlIcon } from "~/components/icons/data-tools-icons";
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
const ShowBackups = lazy(() =>
	import("~/components/dashboard/database/backups/show-backups").then((m) => ({
		default: m.ShowBackups,
	})),
);
const ContainerFreeMonitoring = lazy(() =>
	import(
		"~/components/dashboard/monitoring/free/container/show-free-container-monitoring"
	).then((m) => ({ default: m.ContainerFreeMonitoring })),
);
const AgentServiceMonitoring = lazy(() =>
	import("~/components/dashboard/monitoring/history/agent-monitoring").then(
		(m) => ({ default: m.AgentServiceMonitoring }),
	),
);
const ShowExternalMysqlCredentials = lazy(() =>
	import(
		"~/components/dashboard/mysql/general/show-external-mysql-credentials"
	).then((m) => ({ default: m.ShowExternalMysqlCredentials })),
);
const ShowInternalMysqlCredentials = lazy(() =>
	import(
		"~/components/dashboard/mysql/general/show-internal-mysql-credentials"
	).then((m) => ({ default: m.ShowInternalMysqlCredentials })),
);
const ShowSchedules = lazy(() =>
	import("~/components/dashboard/application/schedules/show-schedules").then(
		(m) => ({ default: m.ShowSchedules }),
	),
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
	"/dashboard/project/$projectId/environment/$environmentId/services/mysql/$mysqlId",
)({
	validateSearch: (search: Record<string, unknown>): { tab?: string } => ({
		tab: typeof search.tab === "string" ? search.tab : undefined,
	}),
	loader: async ({ context, params }) => {
		const mysql = await context.trpc.mysql.one
			.fetch({ mysqlId: params.mysqlId })
			.catch(() => null);
		if (!mysql) {
			throw redirect({ to: "/dashboard/home" });
		}
		await context.trpc.settings.isCloud.prefetch();
		return {
			name: mysql.name,
			projectName: mysql.environment?.project?.name,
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
	const { mysqlId } = Route.useParams();
	return (
		<PermissionScope scope={{ serviceId: mysqlId }}>
			<MySql />
		</PermissionScope>
	);
}

function MySql() {
	const { projectId, environmentId, mysqlId } = Route.useParams();
	const { tab = "general" } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { data } = api.mysql.one.useQuery({ mysqlId });
	const { data: auth } = api.user.get.useQuery();
	const { data: permissions } = useScopedPermissions({ serviceId: mysqlId });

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
			<UseKeyboardNav forPage="mysql" />
			<AdvanceBreadcrumb />
			<div className="flex flex-col gap-4">
				<div className="w-full">
					<div className="flex w-full flex-col">
						<ServiceHeader
							icon={<MysqlIcon />}
							name={data?.name}
							description={data?.description}
							appName={data?.appName}
							storedStatus={data?.applicationStatus}
							serverId={data?.serverId}
							server={data?.server}
							logsHref={`/dashboard/project/${projectId}/environment/${environmentId}/services/mysql/${mysqlId}?tab=logs`}
							actions={
								<>
									{permissions?.service.create && (
										<UpdateMysql mysqlId={mysqlId} />
									)}
									{permissions?.service.create && (
										<TransferService
											id={mysqlId}
											type="mysql"
											serverId={data?.serverId}
										/>
									)}
									{permissions?.service.create &&
										permissions?.service.delete && (
											<RenameService
												id={mysqlId}
												type="mysql"
												appName={data?.appName}
												name={data?.name}
											/>
										)}
									{permissions?.service.delete && (
										<DeleteService id={mysqlId} type="mysql" />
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
												<TabsTrigger value="environment">
													Environment
												</TabsTrigger>
											)}
											{permissions?.logs.read && (
												<TabsTrigger value="logs">Logs</TabsTrigger>
											)}
											{permissions?.monitoring.read &&
												((data?.serverId && isCloud) || !data?.server) && (
													<TabsTrigger value="monitoring">
														Monitoring
													</TabsTrigger>
												)}
											{permissions?.backup.read && (
												<TabsTrigger value="backups">Backups</TabsTrigger>
											)}
											{permissions?.schedule.read && (
												<TabsTrigger value="schedules">Schedules</TabsTrigger>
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
													<ShowGeneralMysql mysqlId={mysqlId} span={7} />
													<ShowExternalMysqlCredentials
														mysqlId={mysqlId}
														span={5}
													/>
													<ShowInternalMysqlCredentials
														mysqlId={mysqlId}
														span={12}
													/>
												</Bento>
											</div>
										</TabsContent>
										{permissions?.envVars.read && (
											<TabsContent value="environment" className="w-full">
												<div className="flex flex-col gap-4 pt-2.5">
													<ShowEnvironment id={mysqlId} type="mysql" />
												</div>
											</TabsContent>
										)}
										{permissions?.monitoring.read && (
											<TabsContent value="monitoring">
												<div className="pt-2.5">
													<div className="flex flex-col gap-4">
														{!(data?.serverId && isCloud) && (
															<ContainerFreeMonitoring
																appName={data?.appName || ""}
																serviceId={data?.mysqlId}
															/>
														)}
														<AgentServiceMonitoring
															serverId={data?.serverId}
															serviceId={mysqlId}
														/>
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
														serviceId={data?.mysqlId}
													/>
												</div>
											</TabsContent>
										)}
										{permissions?.backup.read && (
											<TabsContent value="backups">
												<div className="flex flex-col gap-4 pt-2.5">
													<ShowBackups
														id={mysqlId}
														databaseType="mysql"
														backupType="database"
													/>
												</div>
											</TabsContent>
										)}
										{permissions?.schedule.read && (
											<TabsContent value="schedules">
												<div className="flex flex-col gap-4 pt-2.5">
													<ShowSchedules id={mysqlId} scheduleType="mysql" />
												</div>
											</TabsContent>
										)}
										{permissions?.service.create && (
											<TabsContent value="scale">
												<div className="pt-2.5">
													<DatabaseScaleTab
														engine="mysql"
														databaseId={mysqlId}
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
														id={mysqlId}
														type="mysql"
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
		</div>
	);
}
