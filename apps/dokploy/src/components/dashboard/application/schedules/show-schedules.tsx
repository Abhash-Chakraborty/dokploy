import {
	ClipboardList,
	Clock,
	Loader2,
	Play,
	Terminal,
	Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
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
import { HandleSchedules } from "./handle-schedules";

interface Props {
	id: string;
	scheduleType?: "application" | "compose" | "server" | "dokploy-server";
}

export const ShowSchedules = ({ id, scheduleType = "application" }: Props) => {
	const [runningSchedules, setRunningSchedules] = useState<Set<string>>(
		new Set(),
	);
	const {
		data: schedules,
		isLoading: isLoadingSchedules,
		refetch: refetchSchedules,
	} = api.schedule.list.useQuery(
		{
			id: id || "",
			scheduleType,
		},
		{
			enabled: !!id,
		},
	);
	const utils = api.useUtils();
	const { data: permissions } = usePermissions();
	const canCreate = !!permissions?.schedule.create;
	const canUpdate = !!permissions?.schedule.update;
	const canDelete = !!permissions?.schedule.delete;
	const { mutateAsync: deleteSchedule, isPending: isDeleting } =
		api.schedule.delete.useMutation();
	const { mutateAsync: runManually } = api.schedule.runManually.useMutation();

	const handleRunManually = async (scheduleId: string) => {
		setRunningSchedules((prev) => new Set(prev).add(scheduleId));
		try {
			const result = await runManually({ scheduleId });
			if (result.status === "error") {
				toast.error("Schedule run failed, check the deployment logs");
			} else {
				toast.success("Schedule run successfully");
			}
			await refetchSchedules();
		} catch {
			toast.error("Error running schedule");
		} finally {
			setRunningSchedules((prev) => {
				const newSet = new Set(prev);
				newSet.delete(scheduleId);
				return newSet;
			});
		}
	};

	return (
		<Card>
			<CardHeader>
				<CardTitle>Scheduled tasks</CardTitle>
				<CardDescription>
					Commands that run automatically on a cron schedule.
				</CardDescription>
				{canCreate && schedules && schedules.length > 0 && (
					<CardAction>
						<HandleSchedules id={id} scheduleType={scheduleType} />
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="@container">
				{isLoadingSchedules ? (
					<RecordGridSkeleton height={132} />
				) : schedules && schedules.length > 0 ? (
					<div className={RECORD_GRID}>
						{schedules.map((schedule) => {
							const serverId =
								schedule.serverId ||
								schedule.application?.serverId ||
								schedule.compose?.serverId;
							return (
								<div
									key={schedule.scheduleId}
									className="flex min-w-0 flex-col justify-between gap-3 rounded-lg border border-border/70 p-4"
								>
									<div className="flex min-w-0 items-start gap-3">
										<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
											<Clock className="size-4 text-muted-foreground" />
										</div>
										<div className="min-w-0 flex-1 space-y-1.5">
											<div className="flex items-center gap-2 flex-wrap">
												<h3 className="text-sm font-medium leading-none wrap-anywhere line-clamp-3">
													{schedule.name}
												</h3>
												<Badge
													variant={schedule.enabled ? "default" : "secondary"}
													className="text-[10px] px-1 py-0"
												>
													{schedule.enabled ? "Enabled" : "Disabled"}
												</Badge>
											</div>
											{schedule.description && (
												<p className="text-xs text-muted-foreground/70 wrap-anywhere line-clamp-2">
													{schedule.description}
												</p>
											)}
											<div className="flex items-center gap-2 text-sm text-muted-foreground flex-wrap">
												<Badge
													variant="outline"
													className="font-mono text-[10px] bg-transparent"
												>
													Cron: {schedule.cronExpression}
												</Badge>
												{schedule.scheduleType !== "server" &&
													schedule.scheduleType !== "dokploy-server" && (
														<>
															<span className="text-xs text-muted-foreground/50">
																•
															</span>
															<Badge
																variant="outline"
																className="font-mono text-[10px] bg-transparent"
															>
																{schedule.shellType}
															</Badge>
														</>
													)}
											</div>
											{schedule.command && (
												<div className="flex items-start gap-2 max-w-full">
													<Terminal className="size-3.5 text-muted-foreground/70 shrink-0 mt-0.5" />
													<code className="font-mono text-[10px] text-muted-foreground/70 break-all max-w-[calc(100%-20px)]">
														{schedule.command}
													</code>
												</div>
											)}
										</div>
									</div>
									<div className="-mx-2 -mb-2 flex items-center gap-0.5 border-t border-border/60 px-1 pt-1">
										<ShowDeploymentsModal
											id={schedule.scheduleId}
											type="schedule"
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
															aria-label="Run now"
															disabled={runningSchedules.has(
																schedule.scheduleId,
															)}
															onClick={() =>
																handleRunManually(schedule.scheduleId)
															}
														>
															{runningSchedules.has(schedule.scheduleId) ? (
																<Loader2 className="size-4 animate-spin" />
															) : (
																<Play className="size-4 transition-colors" />
															)}
														</Button>
													</TooltipTrigger>
													<TooltipContent>Run now</TooltipContent>
												</Tooltip>
											</TooltipProvider>
										)}
										{canUpdate && (
											<HandleSchedules
												scheduleId={schedule.scheduleId}
												id={id}
												scheduleType={scheduleType}
											/>
										)}
										{canDelete && (
											<DialogAction
												title="Delete schedule"
												description="Are you sure you want to delete this schedule?"
												type="destructive"
												onClick={async () => {
													await deleteSchedule({
														scheduleId: schedule.scheduleId,
													})
														.then(() => {
															utils.schedule.list.invalidate({
																id,
																scheduleType,
															});
															toast.success("Schedule deleted successfully");
														})
														.catch(() => {
															toast.error("Error deleting schedule");
														});
												}}
											>
												<Button
													variant="ghost"
													size="icon"
													className="hover:text-destructive"
													aria-label="Delete schedule"
													disabled={isDeleting}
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
						icon={Clock}
						title="No scheduled tasks"
						description="Run a command on a schedule, like a cleanup or a report."
						action={
							canCreate && (
								<HandleSchedules id={id} scheduleType={scheduleType} />
							)
						}
					/>
				)}
			</CardContent>
		</Card>
	);
};
