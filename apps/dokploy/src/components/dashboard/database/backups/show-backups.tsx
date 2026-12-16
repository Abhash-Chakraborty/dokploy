import { Link } from "@tanstack/react-router";
import { ClipboardList, DatabaseBackup, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	LastVerify,
	VerifyBackup,
} from "~/components/abhash/backups/verify-backup";
import {
	MariadbIcon,
	MongodbIcon,
	MysqlIcon,
	PostgresqlIcon,
} from "~/components/icons/data-tools-icons";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { usePermissions } from "~/hooks/use-permissions";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import type { ServiceType } from "../../application/advanced/show-resources";
import { ShowDeploymentsModal } from "../../application/deployments/show-deployments-modal";
import { HandleBackup } from "./handle-backup";
import { RestoreBackup } from "./restore-backup";
import { ShowBackupFiles } from "./show-backup-files";
import { useBackupDestinations } from "./use-backup-destinations";

interface Props {
	id: string;
	databaseType?: Exclude<ServiceType, "application" | "redis"> | "web-server";
	backupType?: "database" | "compose";
	/** The surrounding page already names the section. */
	hideHeading?: boolean;
}
export const ShowBackups = ({
	id,
	databaseType,
	backupType = "database",
	hideHeading = false,
}: Props) => {
	const [activeManualBackup, setActiveManualBackup] = useState<
		string | undefined
	>();
	const queryMap =
		backupType === "database"
			? {
					mariadb: () =>
						api.mariadb.one.useQuery({ mariadbId: id }, { enabled: !!id }),
					mongo: () =>
						api.mongo.one.useQuery({ mongoId: id }, { enabled: !!id }),
					mysql: () =>
						api.mysql.one.useQuery({ mysqlId: id }, { enabled: !!id }),
					postgres: () =>
						api.postgres.one.useQuery({ postgresId: id }, { enabled: !!id }),
					libsql: () =>
						api.libsql.one.useQuery({ libsqlId: id }, { enabled: !!id }),
					"web-server": () => api.user.getBackups.useQuery(),
				}
			: {
					compose: () =>
						api.compose.one.useQuery({ composeId: id }, { enabled: !!id }),
				};
	const serviceId = databaseType === "web-server" ? undefined : id;
	const { data } = useBackupDestinations(serviceId, "backup");
	const { data: permissions } = usePermissions();
	const canCreate = !!permissions?.backup.create;
	const canUpdate = !!permissions?.backup.update;
	const canDelete = !!permissions?.backup.delete;
	const canRestore = !!permissions?.backup.restore;
	const key = backupType === "database" ? databaseType : "compose";
	const query = queryMap[key as keyof typeof queryMap];
	const { data: postgres, refetch } = query
		? query()
		: api.mongo.one.useQuery({ mongoId: id }, { enabled: !!id });

	const mutationMap =
		backupType === "database"
			? {
					mariadb: api.backup.manualBackupMariadb.useMutation(),
					mongo: api.backup.manualBackupMongo.useMutation(),
					mysql: api.backup.manualBackupMySql.useMutation(),
					postgres: api.backup.manualBackupPostgres.useMutation(),
					libsql: api.backup.manualBackupLibsql.useMutation(),
					"web-server": api.backup.manualBackupWebServer.useMutation(),
				}
			: {
					compose: api.backup.manualBackupCompose.useMutation(),
				};

	const mutation = mutationMap[key as keyof typeof mutationMap];

	const { mutateAsync: manualBackup, isPending: isManualBackup } = mutation
		? mutation
		: api.backup.manualBackupMongo.useMutation();

	const { mutateAsync: deleteBackup, isPending: isRemoving } =
		api.backup.remove.useMutation();

	return (
		<Card>
			<CardHeader>
				{!hideHeading && (
					<>
						<CardTitle>Backups</CardTitle>
						<CardDescription>
							Scheduled copies of this database, sent to your storage.
						</CardDescription>
					</>
				)}

				{(canCreate || canRestore) &&
					postgres &&
					postgres?.backups?.length > 0 && (
						<CardAction className="flex flex-wrap items-center gap-2 max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-auto max-sm:justify-self-start">
							{canCreate && databaseType !== "web-server" && (
								<HandleBackup
									id={id}
									databaseType={databaseType}
									backupType={backupType}
									refetch={refetch}
								/>
							)}
							{canRestore && (
								<RestoreBackup
									id={id}
									databaseType={databaseType}
									backupType={backupType}
									serverId={
										"serverId" in postgres ? postgres.serverId : undefined
									}
								/>
							)}
						</CardAction>
					)}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{data?.length === 0 ? (
					<EmptyState
						icon={DatabaseBackup}
						title="No storage destination"
						description="Backups need at least one S3 destination to upload to."
						action={
							<Button asChild size="sm" variant="outline">
								<Link to="/dashboard/backups" search={{ tab: "storage" }}>
									Open S3 destinations
								</Link>
							</Button>
						}
					/>
				) : (
					<div className="flex flex-col gap-4 w-full">
						{postgres?.backups.length === 0 ? (
							<EmptyState
								icon={DatabaseBackup}
								title="No backups yet"
								description="Schedule a backup, or restore one from a destination."
								action={
									<>
										{canCreate && (
											<HandleBackup
												id={id}
												databaseType={databaseType}
												backupType={backupType}
												refetch={refetch}
											/>
										)}
										{canRestore && (
											<RestoreBackup
												id={id}
												databaseType={databaseType}
												backupType={backupType}
												serverId={
													"serverId" in postgres ? postgres.serverId : undefined
												}
											/>
										)}
									</>
								}
							/>
						) : (
							<div className="flex flex-col gap-4">
								{backupType === "compose" && (
									<AlertBlock title="Compose backups" className="max-w-3xl">
										Make sure the compose is running before creating a backup.
									</AlertBlock>
								)}
								<div className="flex flex-col divide-y divide-border/70">
									{postgres?.backups.map((backup) => {
										const serverId =
											"serverId" in postgres ? postgres.serverId : undefined;

										return (
											<div key={backup.backupId}>
												<div className="flex w-full flex-col justify-between gap-4 py-4 md:flex-row md:items-start">
													<div className="flex w-full flex-col gap-3">
														<div className="flex items-center gap-3">
															{backup.backupType === "compose" && (
																<div className="flex size-8 items-center justify-center rounded-md">
																	{backup.databaseType === "postgres" && (
																		<PostgresqlIcon className="size-7" />
																	)}
																	{backup.databaseType === "mysql" && (
																		<MysqlIcon className="size-7" />
																	)}
																	{backup.databaseType === "mariadb" && (
																		<MariadbIcon className="size-7" />
																	)}
																	{backup.databaseType === "mongo" && (
																		<MongodbIcon className="size-7" />
																	)}
																</div>
															)}
															<div className="flex flex-col gap-1">
																{backup.backupType === "compose" && (
																	<div className="flex items-center gap-2">
																		<h3 className="font-medium">
																			{backup.serviceName}
																		</h3>
																		<span className="px-1.5 py-0.5 rounded-full bg-muted text-xs font-medium capitalize">
																			{backup.databaseType}
																		</span>
																	</div>
																)}
																<div className="flex items-center gap-2">
																	<div
																		className={cn(
																			"size-1.5 rounded-full",
																			backup.enabled
																				? "bg-green-500"
																				: "bg-red-500",
																		)}
																	/>
																	<span className="text-xs text-muted-foreground">
																		{backup.enabled ? "Active" : "Inactive"}
																	</span>
																	<LastVerify backupId={backup.backupId} />
																</div>
															</div>
														</div>

														<div className="grid grid-cols-2 gap-x-8 gap-y-2 sm:grid-cols-3 xl:grid-cols-6">
															<div className="min-w-0">
																<span className="text-xs text-muted-foreground">
																	Destination
																</span>
																<p className="mt-0.5 truncate text-[13px]">
																	{backup.destination.name}
																</p>
															</div>

															<div className="min-w-0">
																<span className="text-xs text-muted-foreground">
																	Database
																</span>
																<p className="mt-0.5 truncate text-[13px]">
																	{backup.database}
																</p>
															</div>

															<div className="min-w-0">
																<span className="text-xs text-muted-foreground">
																	Schedule
																</span>
																<p className="mt-0.5 truncate text-[13px]">
																	{backup.schedule}
																</p>
															</div>

															<div className="min-w-0">
																<span className="text-xs text-muted-foreground">
																	Storage prefix
																</span>
																<p className="mt-0.5 truncate text-[13px]">
																	{backup.prefix}
																</p>
															</div>

															{backup.customName && (
																<div className="min-w-0">
																	<span className="text-xs text-muted-foreground">
																		Custom name
																	</span>
																	<p className="mt-0.5 truncate text-[13px]">
																		{backup.customName}
																	</p>
																</div>
															)}

															<div className="min-w-0">
																<span className="text-xs text-muted-foreground">
																	Keep latest
																</span>
																<p className="mt-0.5 truncate text-[13px]">
																	{backup.keepLatestCount || "All"}
																</p>
															</div>
														</div>
													</div>

													<div className="flex shrink-0 flex-row flex-wrap items-center gap-1.5 md:self-center">
														{canRestore && (
															<VerifyBackup backupId={backup.backupId} />
														)}
														<ShowDeploymentsModal
															id={backup.backupId}
															type="backup"
															serverId={serverId || undefined}
														>
															<Button
																variant="ghost"
																size="icon"
																className="size-8"
																aria-label="Run history"
															>
																<ClipboardList className="size-4" />
															</Button>
														</ShowDeploymentsModal>
														{canCreate && (
															<TooltipProvider delayDuration={0}>
																<Tooltip>
																	<TooltipTrigger asChild>
																		<Button
																			type="button"
																			variant="ghost"
																			size="icon"
																			className="size-8"
																			aria-label="Run backup now"
																			isLoading={
																				isManualBackup &&
																				activeManualBackup === backup.backupId
																			}
																			onClick={async () => {
																				setActiveManualBackup(backup.backupId);
																				await manualBackup({
																					backupId: backup.backupId as string,
																				})
																					.then(async () => {
																						toast.success("Backup finished");
																					})
																					.catch(() => {
																						toast.error(
																							"Error creating the manual backup",
																						);
																					});
																				setActiveManualBackup(undefined);
																			}}
																		>
																			<Play className="size-4 " />
																		</Button>
																	</TooltipTrigger>
																	<TooltipContent>
																		Run backup now
																	</TooltipContent>
																</Tooltip>
															</TooltipProvider>
														)}

														<ShowBackupFiles backupId={backup.backupId} />
														{canUpdate && (
															<HandleBackup
																id={serviceId}
																backupType={backup.backupType}
																backupId={backup.backupId}
																databaseType={backup.databaseType}
																refetch={refetch}
															/>
														)}
														{canDelete && (
															<DialogAction
																title="Delete backup"
																description="Are you sure you want to delete this backup?"
																type="destructive"
																onClick={async () => {
																	await deleteBackup({
																		backupId: backup.backupId,
																	})
																		.then(() => {
																			refetch();
																			toast.success(
																				"Backup deleted successfully",
																			);
																		})
																		.catch(() => {
																			toast.error("Error deleting backup");
																		});
																}}
															>
																<Button
																	variant="ghost"
																	size="icon"
																	className="size-8 hover:text-destructive"
																	aria-label="Delete backup"
																	isLoading={isRemoving}
																>
																	<Trash2 className="size-4" />
																</Button>
															</DialogAction>
														)}
													</div>
												</div>
											</div>
										);
									})}
								</div>
							</div>
						)}
					</div>
				)}
			</CardContent>
		</Card>
	);
};
