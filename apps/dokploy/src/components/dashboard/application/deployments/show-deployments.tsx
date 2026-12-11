import { formatDistanceToNow } from "date-fns";
import {
	Ban,
	ChevronDown,
	ChevronRight,
	ChevronUp,
	Clock,
	MoreHorizontal,
	Paintbrush,
	RefreshCcw,
	Scissors,
	Settings,
	SquareStackIcon,
	Trash2,
} from "lucide-react";
import React, { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
	DeploymentThumb,
	useDeploymentPreviews,
} from "~/components/abhash/previews/deployment-previews";
import { AlertBlock } from "~/components/shared/alert-block";
import { DateTooltip } from "~/components/shared/date-tooltip";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	EmptyState,
	KeyValue,
	KeyValueList,
	StatTile,
} from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { StatusTooltip } from "~/components/shared/status-tooltip";
import { CredentialValue } from "~/components/shared/toggle-visibility-input";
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
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "~/components/ui/collapsible";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { api, type RouterOutputs } from "~/utils/api";
import { ShowRollbackSettings } from "../rollbacks/show-rollback-settings";
import { CancelQueues } from "./cancel-queues";
import { ClearDeployments } from "./clear-deployments";
import { KillBuild } from "./kill-build";
import { RefreshToken } from "./refresh-token";
import { ShowDeployment } from "./show-deployment";

interface Props {
	id: string;
	type:
		| "application"
		| "compose"
		| "schedule"
		| "server"
		| "backup"
		| "previewDeployment"
		| "volumeBackup";
	refreshToken?: string;
	serverId?: string;
}

const formatDuration = (seconds: number) => {
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	const remainingSeconds = seconds % 60;
	return `${minutes}m ${remainingSeconds}s`;
};

export const ShowDeployments = ({
	id,
	type,
	refreshToken,
	serverId,
}: Props) => {
	const [activeLog, setActiveLog] = useState<
		RouterOutputs["deployment"]["all"][number] | null
	>(null);
	const [removingDeploymentIds, setRemovingDeploymentIds] = useState<
		Set<string>
	>(new Set());
	const { data: deployments, isPending: isLoadingDeployments } =
		api.deployment.allByType.useQuery(
			{
				id,
				type,
			},
			{
				enabled: !!id,
				refetchInterval: 1000,
			},
		);

	const { data: isCloud } = api.settings.isCloud.useQuery();
	const previews = useDeploymentPreviews(
		type === "application" || type === "compose" || type === "previewDeployment"
			? (deployments ?? [])
			: [],
	);

	const { mutateAsync: rollback, isPending: isRollingBack } =
		api.rollback.rollback.useMutation();
	const { mutateAsync: killProcess, isPending: isKillingProcess } =
		api.deployment.killProcess.useMutation();
	const { mutateAsync: removeDeployment } =
		api.deployment.removeDeployment.useMutation();

	// Cancel deployment mutations
	const {
		mutateAsync: cancelApplicationDeployment,
		isPending: isCancellingApp,
	} = api.application.cancelDeployment.useMutation();
	const {
		mutateAsync: cancelComposeDeployment,
		isPending: isCancellingCompose,
	} = api.compose.cancelDeployment.useMutation();

	const [openDialog, setOpenDialog] = useState<
		"clear" | "kill" | "cancel" | "rollbacks" | null
	>(null);
	const dialogProps = (name: NonNullable<typeof openDialog>) => ({
		open: openDialog === name,
		onOpenChange: (open: boolean) => setOpenDialog(open ? name : null),
	});
	const [url, setUrl] = React.useState("");
	const [expandedDescriptions, setExpandedDescriptions] = useState<Set<string>>(
		new Set(),
	);

	const webhookUrl = useMemo(
		() =>
			`${url}/api/deploy${type === "compose" ? "/compose" : ""}/${refreshToken}`,
		[url, refreshToken, type],
	);

	const MAX_DESCRIPTION_LENGTH = 200;

	const truncateDescription = (description: string): string => {
		if (description.length <= MAX_DESCRIPTION_LENGTH) {
			return description;
		}
		const truncated = description.slice(0, MAX_DESCRIPTION_LENGTH);
		const lastSpace = truncated.lastIndexOf(" ");
		if (lastSpace > MAX_DESCRIPTION_LENGTH - 20 && lastSpace > 0) {
			return `${truncated.slice(0, lastSpace)}...`;
		}
		return `${truncated}...`;
	};

	// Check for stuck deployment (more than 9 minutes) - only for the most recent deployment
	const stuckDeployment = useMemo(() => {
		if (!isCloud || !deployments || deployments.length === 0) return null;

		const now = Date.now();
		const NINE_MINUTES = 10 * 60 * 1000; // 9 minutes in milliseconds

		// Get the most recent deployment (first in the list since they're sorted by date)
		const mostRecentDeployment = deployments[0];

		if (
			!mostRecentDeployment ||
			mostRecentDeployment.status !== "running" ||
			!mostRecentDeployment.startedAt
		) {
			return null;
		}

		const startTime = new Date(mostRecentDeployment.startedAt).getTime();
		const elapsed = now - startTime;

		return elapsed > NINE_MINUTES ? mostRecentDeployment : null;
	}, [isCloud, deployments]);
	useEffect(() => {
		setUrl(document.location.origin);
	}, []);

	return (
		<Card>
			<CardHeader>
				<CardTitle>Deployments</CardTitle>
				<CardDescription>
					The last 10 deployments of this {type}.
				</CardDescription>
				{(type === "application" || type === "compose") && (
					<CardAction>
						<DeploymentsMenu
							type={type}
							isCloud={!!isCloud}
							count={deployments?.length ?? 0}
							building={deployments?.[0]?.status === "running"}
							onOpen={setOpenDialog}
						/>
						<ClearDeployments id={id} type={type} {...dialogProps("clear")} />
						<KillBuild id={id} type={type} {...dialogProps("kill")} />
						<CancelQueues id={id} type={type} {...dialogProps("cancel")} />
						{type === "application" && (
							<ShowRollbackSettings
								applicationId={id}
								{...dialogProps("rollbacks")}
							/>
						)}
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{stuckDeployment && (type === "application" || type === "compose") && (
					<AlertBlock type="warning">
						<div className="flex flex-col gap-2">
							<div>
								<div className="font-medium text-sm">The build looks stuck</div>
								<p className="text-sm">
									It has been running for more than 10 minutes. You can cancel
									it.
								</p>
							</div>
							<Button
								variant="destructive"
								size="sm"
								className="w-fit"
								isLoading={
									type === "application" ? isCancellingApp : isCancellingCompose
								}
								onClick={async () => {
									try {
										if (type === "application") {
											await cancelApplicationDeployment({
												applicationId: id,
											});
										} else if (type === "compose") {
											await cancelComposeDeployment({
												composeId: id,
											});
										}
										toast.success("Deployment cancellation requested");
									} catch (error) {
										toast.error(
											error instanceof Error
												? error.message
												: "Failed to cancel deployment",
										);
									}
								}}
							>
								Cancel deployment
							</Button>
						</div>
					</AlertBlock>
				)}
				{(type === "application" || type === "compose") &&
					deployments &&
					deployments.length > 0 && <DeploymentStats rows={deployments} />}

				{isLoadingDeployments ? (
					<ListSkeleton rowHeight={76} />
				) : deployments?.length === 0 ? (
					<EmptyState
						icon={SquareStackIcon}
						title="No deployments yet"
						description="Each deploy shows up here with its logs."
					/>
				) : (
					<div className="flex flex-col divide-y divide-border/70">
						{deployments?.map((deployment, index) => {
							const titleText = deployment?.title?.trim() || "";
							const needsTruncation = titleText.length > MAX_DESCRIPTION_LENGTH;
							const isExpanded = expandedDescriptions.has(
								deployment.deploymentId,
							);
							const canDelete =
								deployment.status === "done" || deployment.status === "error";

							return (
								<div
									key={deployment.deploymentId}
									className="flex flex-col gap-4 py-3 first:pt-0 sm:flex-row sm:items-center sm:justify-between"
								>
									<DeploymentThumb
										deploymentId={deployment.deploymentId}
										rows={previews}
									/>
									<div className="flex flex-1 flex-col min-w-0">
										<span className="flex items-center gap-2 text-sm font-medium capitalize text-foreground">
											{index + 1}. {deployment.status}
											<StatusTooltip
												status={deployment?.status}
												className="size-2.5"
											/>
										</span>

										<div className="flex flex-col gap-1">
											<span className="wrap-break-word text-sm text-muted-foreground whitespace-pre-wrap">
												{isExpanded || !needsTruncation
													? titleText
													: truncateDescription(titleText)}
											</span>
											{needsTruncation && (
												<button
													type="button"
													onClick={() => {
														const next = new Set(expandedDescriptions);
														if (next.has(deployment.deploymentId)) {
															next.delete(deployment.deploymentId);
														} else {
															next.add(deployment.deploymentId);
														}
														setExpandedDescriptions(next);
													}}
													className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors w-fit mt-1 cursor-pointer"
													aria-label={
														isExpanded
															? "Collapse commit message"
															: "Expand commit message"
													}
												>
													{isExpanded ? (
														<>
															<ChevronUp className="size-3" />
															Show less
														</>
													) : (
														<>
															<ChevronDown className="size-3" />
															Show more
														</>
													)}
												</button>
											)}
											{/* Hash (from description) - shown in compact form */}
											{deployment.description?.trim() && (
												<span className="wrap-anywhere text-xs text-muted-foreground font-mono">
													{deployment.description}
												</span>
											)}
										</div>
									</div>
									<div className="flex w-full flex-col items-start gap-2 sm:w-auto sm:max-w-[300px] sm:items-end sm:justify-start">
										<div className="text-sm capitalize text-muted-foreground flex flex-wrap items-center gap-2">
											<DateTooltip date={deployment.createdAt} />
											{deployment.startedAt && deployment.finishedAt && (
												<Badge
													variant="outline"
													className="text-[10px] gap-1 flex items-center"
												>
													<Clock className="size-3" />
													{formatDuration(
														Math.floor(
															(new Date(deployment.finishedAt).getTime() -
																new Date(deployment.startedAt).getTime()) /
																1000,
														),
													)}
												</Badge>
											)}
										</div>

										<div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center sm:justify-end">
											{deployment.pid && deployment.status === "running" && (
												<DialogAction
													title="Kill process"
													description="Are you sure you want to kill the process?"
													type="default"
													onClick={async () => {
														await killProcess({
															deploymentId: deployment.deploymentId,
														})
															.then(() => {
																toast.success("Process killed successfully");
															})
															.catch(() => {
																toast.error("Error killing process");
															});
													}}
												>
													<Button
														variant="destructive"
														size="sm"
														isLoading={isKillingProcess}
														className="w-full sm:w-auto"
													>
														Kill process
													</Button>
												</DialogAction>
											)}
											<Button
												onClick={() => {
													setActiveLog(deployment);
												}}
												className="w-full sm:w-auto"
											>
												View
											</Button>

											{canDelete && (
												<DialogAction
													title="Delete deployment"
													description="Are you sure you want to delete this deployment? This action cannot be undone."
													type="default"
													onClick={async () => {
														setRemovingDeploymentIds((deploymentIds) => {
															const nextDeploymentIds = new Set(deploymentIds);
															nextDeploymentIds.add(deployment.deploymentId);
															return nextDeploymentIds;
														});
														try {
															await removeDeployment({
																deploymentId: deployment.deploymentId,
															});
															toast.success("Deployment deleted successfully");
														} catch (error) {
															toast.error("Error deleting deployment");
														} finally {
															setRemovingDeploymentIds((deploymentIds) => {
																const nextDeploymentIds = new Set(
																	deploymentIds,
																);
																nextDeploymentIds.delete(
																	deployment.deploymentId,
																);
																return nextDeploymentIds;
															});
														}
													}}
												>
													<Button
														variant="destructive"
														size="sm"
														isLoading={removingDeploymentIds.has(
															deployment.deploymentId,
														)}
													>
														Delete
														<Trash2 className="size-4" />
													</Button>
												</DialogAction>
											)}

											{deployment?.rollback &&
												deployment.status === "done" &&
												type === "application" && (
													<DialogAction
														title="Rollback to this deployment"
														description={
															<div className="flex flex-col gap-3">
																<p>
																	Are you sure you want to rollback to this
																	deployment?
																</p>
																<AlertBlock type="info" className="text-sm">
																	Please wait a few seconds while the image is
																	pulled from the registry. Your application
																	should be running shortly.
																</AlertBlock>
															</div>
														}
														type="default"
														onClick={async () => {
															await rollback({
																rollbackId: deployment.rollback.rollbackId,
															})
																.then(() => {
																	toast.success(
																		"Rollback initiated successfully",
																	);
																})
																.catch(() => {
																	toast.error("Error initiating rollback");
																});
														}}
													>
														<Button
															variant="secondary"
															size="sm"
															isLoading={isRollingBack}
															className="w-full sm:w-auto"
														>
															<RefreshCcw className="size-4" />
															Rollback
														</Button>
													</DialogAction>
												)}
										</div>
									</div>
								</div>
							);
						})}
					</div>
				)}
				{refreshToken && (
					<Collapsible className="border-t border-border/70 pt-3">
						<CollapsibleTrigger className="group flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground hover:text-foreground">
							<ChevronRight className="size-4 transition-transform duration-150 group-data-[state=open]:rotate-90" />
							Triggers
						</CollapsibleTrigger>
						<CollapsibleContent className="flex flex-col gap-2 pt-3">
							<KeyValueList>
								<KeyValue label="Webhook URL">
									<CredentialValue value={webhookUrl}>
										{(type === "application" || type === "compose") && (
											<RefreshToken id={id} type={type} />
										)}
									</CredentialValue>
								</KeyValue>
							</KeyValueList>
							<p className="text-[13px] text-muted-foreground">
								Call this URL from your Git provider or registry to redeploy.
							</p>
						</CollapsibleContent>
					</Collapsible>
				)}
				<ShowDeployment
					serverId={activeLog?.buildServerId || serverId}
					open={Boolean(activeLog && activeLog.logPath !== null)}
					onClose={() => setActiveLog(null)}
					logPath={activeLog?.logPath || ""}
					errorMessage={activeLog?.errorMessage || ""}
				/>
			</CardContent>
		</Card>
	);
};

function DeploymentsMenu({
	type,
	isCloud,
	count,
	building,
	onOpen,
}: {
	type: "application" | "compose";
	isCloud: boolean;
	count: number;
	building: boolean;
	onOpen: (dialog: "clear" | "kill" | "cancel" | "rollbacks") => void;
}) {
	return (
		<DropdownMenu modal={false}>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="icon" aria-label="Deployment actions">
					<MoreHorizontal className="size-4" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-60">
				<MenuEntry
					icon={Paintbrush}
					label="Clear deployments"
					reason={count > 1 ? undefined : "Only the active deployment is left"}
					onSelect={() => onOpen("clear")}
				/>
				<MenuEntry
					icon={Scissors}
					label="Kill build"
					reason={building ? undefined : "No build is running"}
					onSelect={() => onOpen("kill")}
				/>
				{!isCloud && (
					<MenuEntry
						icon={Ban}
						label="Cancel queued deploys"
						onSelect={() => onOpen("cancel")}
					/>
				)}
				{type === "application" && (
					<>
						<DropdownMenuSeparator />
						<MenuEntry
							icon={Settings}
							label="Rollback settings"
							onSelect={() => onOpen("rollbacks")}
						/>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function MenuEntry({
	icon: Icon,
	label,
	reason,
	onSelect,
}: {
	icon: typeof Settings;
	label: string;
	reason?: string;
	onSelect: () => void;
}) {
	return (
		<DropdownMenuItem disabled={!!reason} onSelect={onSelect}>
			<Icon className="size-4" />
			<span className="flex flex-col">
				{label}
				{reason && (
					<span className="text-xs text-muted-foreground">{reason}</span>
				)}
			</span>
		</DropdownMenuItem>
	);
}

type DeploymentRow = RouterOutputs["deployment"]["allByType"][number];

const STATUS_LABEL: Record<string, string> = {
	done: "Succeeded",
	error: "Failed",
	running: "Running",
	cancelled: "Cancelled",
};

const secondsBetween = (row: DeploymentRow) =>
	row.startedAt && row.finishedAt
		? Math.floor(
				(new Date(row.finishedAt).getTime() -
					new Date(row.startedAt).getTime()) /
					1000,
			)
		: null;

// Everything here is counted from the deployments already listed below, so
// the tiles and the list never disagree.
function DeploymentStats({ rows }: { rows: DeploymentRow[] }) {
	const latest = rows[0];
	const succeeded = rows.filter((row) => row.status === "done").length;
	const failed = rows.filter((row) => row.status === "error").length;
	const durations = rows
		.filter((row) => row.status === "done")
		.map(secondsBetween)
		.filter((seconds): seconds is number => seconds !== null);
	const average = durations.length
		? Math.round(
				durations.reduce((sum, value) => sum + value, 0) / durations.length,
			)
		: null;
	const scope = `Last ${rows.length} deployment${rows.length === 1 ? "" : "s"}`;
	return (
		<Bento>
			<StatTile
				label="Latest"
				value={
					latest ? (
						<span className="capitalize">
							{STATUS_LABEL[latest.status ?? ""] ?? latest.status}
						</span>
					) : (
						"None"
					)
				}
				hint={
					latest
						? formatDistanceToNow(new Date(latest.createdAt), {
								addSuffix: true,
							})
						: undefined
				}
			/>
			<StatTile label="Succeeded" value={succeeded} hint={scope} />
			<StatTile label="Failed" value={failed} hint={scope} />
			<StatTile
				label="Average build"
				value={average === null ? "None" : formatDuration(average)}
				hint={
					durations.length
						? `Over ${durations.length} successful build${durations.length === 1 ? "" : "s"}`
						: "No finished builds yet"
				}
			/>
		</Bento>
	);
}
