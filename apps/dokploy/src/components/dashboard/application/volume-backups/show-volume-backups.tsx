import {
	ClipboardList,
	DatabaseBackup,
	Loader2,
	Play,
	Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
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
				{volumeBackups && volumeBackups.length > 0 && (
					<CardAction className="flex flex-wrap items-center gap-2 max-sm:col-start-1 max-sm:row-span-1 max-sm:row-start-auto max-sm:justify-self-start">
						<HandleVolumeBackups id={id} volumeBackupType={type} />
						<RestoreVolumeBackups id={id} type={type} serverId={serverId} />
					</CardAction>
				)}
			</CardHeader>
			<CardContent>
				{isLoadingVolumeBackups ? (
					<div className="flex items-center gap-2 text-[13px] text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
						Loading volume backups...
					</div>
				) : volumeBackups && volumeBackups.length > 0 ? (
					<div className="flex flex-col divide-y divide-border/70">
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
									className="flex w-full flex-col flex-wrap justify-between gap-x-4 gap-y-2 py-3 first:pt-0 sm:flex-row sm:flex-nowrap sm:items-center"
								>
									<div className="flex items-start gap-3 w-full sm:w-auto">
										<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
											<DatabaseBackup className="size-4 text-muted-foreground" />
										</div>
										<div className="space-y-1.5 w-full sm:w-auto">
											<div className="flex items-center gap-2">
												<h3 className="text-sm font-medium leading-none">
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
										</div>
									</div>
									<div className="flex items-center gap-1">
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
														{runningBackups.has(volumeBackup.volumeBackupId) ? (
															<Loader2 className="size-4 animate-spin" />
														) : (
															<Play className="size-4 transition-colors" />
														)}
													</Button>
												</TooltipTrigger>
												<TooltipContent>Run backup now</TooltipContent>
											</Tooltip>
										</TooltipProvider>
										<HandleVolumeBackups
											volumeBackupId={volumeBackup.volumeBackupId}
											id={id}
											volumeBackupType={type}
										/>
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
														toast.success("Volume backup deleted successfully");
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
							<>
								<HandleVolumeBackups id={id} volumeBackupType={type} />
								<RestoreVolumeBackups id={id} type={type} serverId={serverId} />
							</>
						}
					/>
				)}
			</CardContent>
		</Card>
	);
};
