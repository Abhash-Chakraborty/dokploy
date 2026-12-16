import {
	ClipboardList,
	DatabaseBackup,
	Loader2,
	Play,
	Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	LastVerify,
	VerifyBackup,
} from "~/components/abhash/backups/verify-backup";
import {
	RECORD_GRID,
	RecordGridSkeleton,
} from "~/components/dashboard/shared/service-skeletons";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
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
import { api } from "~/utils/api";
import { ShowDeploymentsModal } from "../deployments/show-deployments-modal";
import { HandleVolumeBackups } from "./handle-volume-backups";
import { RestoreVolumeBackups } from "./restore-volume-backups";

interface Props {
	id: string;
	type?: "application" | "compose";
	serverId?: string;
}

export const ShowVolumeBackups = ({
	id,
	type = "application",
	serverId,
}: Props) => {
	const [runningBackups, setRunningBackups] = useState<Set<string>>(new Set());
	const {
		data: volumeBackups,
		isLoading: isLoadingVolumeBackups,
		refetch: refetchVolumeBackups,
	} = api.volumeBackups.list.useQuery(
		{
			id: id || "",
			volumeBackupType: type,
		},
		{
			enabled: !!id,
		},
	);
	const utils = api.useUtils();
	const { data: permissions } = usePermissions();
	const canCreate = !!permissions?.volumeBackup.create;
	const canUpdate = !!permissions?.volumeBackup.update;
	const canDelete = !!permissions?.volumeBackup.delete;
	const canRestore = !!permissions?.volumeBackup.restore;
	const { mutateAsync: deleteVolumeBackup, isPending: isDeleting } =
		api.volumeBackups.delete.useMutation();
	const { mutateAsync: runManually } =
		api.volumeBackups.runManually.useMutation();

	const handleRunManually = async (volumeBackupId: string) => {
		setRunningBackups((prev) => new Set(prev).add(volumeBackupId));
		try {
			await runManually({ volumeBackupId });
			toast.success("Volume backup run successfully");
			await refetchVolumeBackups();
		} catch {
			toast.error("Error running volume backup");
		} finally {
			setRunningBackups((prev) => {
				const newSet = new Set(prev);
				newSet.delete(volumeBackupId);
				return newSet;
			});
		}
	};

	return (
		<Card>
			<CardHeader>
				<CardTitle>Volume backups</CardTitle>
				<CardDescription>
					Back up Docker volumes on a cron schedule.
				</CardDescription>
				{(canCreate || canRestore) &&
					volumeBackups &&
					volumeBackups.length > 0 && (
						<CardAction className="flex flex-wrap items-center gap-2 max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-auto max-sm:justify-self-start">
							{canCreate && (
								<HandleVolumeBackups id={id} volumeBackupType={type} />
							)}
							{canRestore && (
								<RestoreVolumeBackups id={id} type={type} serverId={serverId} />
							)}
						</CardAction>
					)}
			</CardHeader>
			<CardContent className="@container">
				{isLoadingVolumeBackups ? (
					<RecordGridSkeleton height={84} />
				) : volumeBackups && volumeBackups.length > 0 ? (
					<div className={RECORD_GRID}>
						{volumeBackups.map((volumeBackup) => {
							const serverId =
								volumeBackup.application?.serverId ||
								volumeBackup.postgres?.serverId ||
								volumeBackup.mysql?.serverId ||
								volumeBackup.mariadb?.serverId ||
								volumeBackup.mongo?.serverId ||
								volumeBackup.redis?.serverId ||
								volumeBackup.compose?.serverId;
							return (
								<div
									key={volumeBackup.volumeBackupId}
									className="flex min-w-0 items-start justify-between gap-3 rounded-lg border border-border/70 p-4"
								>
									<div className="flex min-w-0 items-start gap-3">
										<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
											<DatabaseBackup className="size-4 text-muted-foreground" />
										</div>
										<div className="min-w-0 space-y-1.5">
											<div className="flex min-w-0 items-center gap-2">
												<h3 className="truncate text-sm font-medium leading-none">
													{volumeBackup.name}
												</h3>
												<Badge
													variant={
														volumeBackup.enabled ? "default" : "secondary"
													}
													className="text-[10px] px-1 py-0"
												>
													{volumeBackup.enabled ? "Enabled" : "Disabled"}
												</Badge>
											</div>
											<div className="flex items-center gap-2 text-sm text-muted-foreground">
												<Badge
													variant="outline"
													className="font-mono text-[10px] bg-transparent"
												>
													Cron: {volumeBackup.cronExpression}
												</Badge>
											</div>
											<LastVerify
												volumeBackupId={volumeBackup.volumeBackupId}
											/>
										</div>
									</div>
									<div className="-my-1 -mr-2 flex shrink-0 items-center gap-0.5">
										<VerifyBackup
											volumeBackupId={volumeBackup.volumeBackupId}
										/>
										<ShowDeploymentsModal
											id={volumeBackup.volumeBackupId}
											type="volumeBackup"
											serverId={serverId || undefined}
										>
											<Button
												variant="ghost"
												size="icon"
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
															aria-label="Run backup now"
															disabled={runningBackups.has(
																volumeBackup.volumeBackupId,
															)}
															onClick={() =>
																handleRunManually(volumeBackup.volumeBackupId)
															}
														>
															{runningBackups.has(
																volumeBackup.volumeBackupId,
															) ? (
																<Loader2 className="size-4 animate-spin" />
															) : (
																<Play className="size-4 transition-colors" />
															)}
														</Button>
													</TooltipTrigger>
													<TooltipContent>Run backup now</TooltipContent>
												</Tooltip>
											</TooltipProvider>
										)}
										{canUpdate && (
											<HandleVolumeBackups
												volumeBackupId={volumeBackup.volumeBackupId}
												id={id}
												volumeBackupType={type}
											/>
										)}
										{canDelete && (
											<DialogAction
												title="Delete volume backup"
												description="Are you sure you want to delete this volume backup?"
												type="destructive"
												onClick={async () => {
													await deleteVolumeBackup({
														volumeBackupId: volumeBackup.volumeBackupId,
													})
														.then(() => {
															utils.volumeBackups.list.invalidate({
																id,
																volumeBackupType: type,
															});
															toast.success(
																"Volume backup deleted successfully",
															);
														})
														.catch(() => {
															toast.error("Error deleting volume backup");
														});
												}}
											>
												<Button
													variant="ghost"
													size="icon"
													className="hover:text-destructive"
													aria-label="Delete volume backup"
													isLoading={isDeleting}
												>
													<Trash2 className="size-4" />
												</Button>
											</DialogAction>
										)}
									</div>
								</div>
							);
						})}
					</div>
				) : (
					<EmptyState
						icon={DatabaseBackup}
						title="No volume backups"
						description="Back up a volume on a schedule, or restore one from an earlier backup."
						action={
							(canCreate || canRestore) && (
								<>
									{canCreate && (
										<HandleVolumeBackups id={id} volumeBackupType={type} />
									)}
									{canRestore && (
										<RestoreVolumeBackups
											id={id}
											type={type}
											serverId={serverId}
										/>
									)}
								</>
							)
						}
					/>
				)}
			</CardContent>
		</Card>
	);
};
