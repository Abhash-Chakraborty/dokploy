import {
	ExternalLink,
	FileText,
	GitPullRequest,
	Hammer,
	PenSquare,
	SquareStackIcon,
	Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { RecordGridSkeleton } from "~/components/dashboard/shared/service-skeletons";
import { GithubIcon } from "~/components/icons/data-tools-icons";
import { DateTooltip } from "~/components/shared/date-tooltip";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { StatusTooltip } from "~/components/shared/status-tooltip";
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
import { ShowModalLogs } from "../../settings/web-server/show-modal-logs";
import { ShowDeploymentsModal } from "../deployments/show-deployments-modal";
import { AddPreviewDomain } from "./add-preview-domain";
import { CreatePreview } from "./create-preview";
import { ShowPreviewSettings } from "./show-preview-settings";

interface Props {
	applicationId: string;
}

export const ShowPreviewDeployments = ({ applicationId }: Props) => {
	const { data } = api.application.one.useQuery({ applicationId });
	const { data: permissions } = usePermissions();
	const canConfigure = !!permissions?.service.create;
	const canDeploy = !!permissions?.deployment.create;
	const canCancel = !!permissions?.deployment.cancel;
	const canAddDomain = !!permissions?.domain.create;

	const { mutateAsync: deletePreviewDeployment, isPending } =
		api.previewDeployment.delete.useMutation();

	const { mutateAsync: redeployPreviewDeployment } =
		api.previewDeployment.redeploy.useMutation();

	const {
		data: previewDeployments,
		refetch: refetchPreviewDeployments,
		isLoading: isLoadingPreviewDeployments,
	} = api.previewDeployment.all.useQuery(
		{ applicationId },
		{
			enabled: !!applicationId,
			refetchInterval: 2000,
		},
	);

	const handleDeletePreviewDeployment = async (previewDeploymentId: string) => {
		deletePreviewDeployment({
			previewDeploymentId: previewDeploymentId,
		})
			.then(() => {
				refetchPreviewDeployments();
				toast.success("Preview deployment deleted");
			})
			.catch((error) => {
				toast.error(error.message);
			});
	};

	return (
		<Card>
			<CardHeader>
				<CardTitle>Preview deployments</CardTitle>
				<CardDescription>
					A separate deployment for each pull request or branch, to test changes
					before they reach production.
				</CardDescription>
				<CardAction className="flex flex-wrap items-center gap-2">
					{canDeploy && data?.isPreviewDeploymentsActive && (
						<CreatePreview
							key={data.sourceType}
							applicationId={applicationId}
							isDocker={data.sourceType === "docker"}
						/>
					)}
					{canConfigure && data?.isPreviewDeploymentsActive && (
						<ShowPreviewSettings applicationId={applicationId} />
					)}
				</CardAction>
			</CardHeader>
			<CardContent className="@container flex flex-col gap-4">
				{data?.isPreviewDeploymentsActive ? (
					<>
						{isLoadingPreviewDeployments ? (
							<RecordGridSkeleton count={2} height={148} />
						) : !previewDeployments?.length ? (
							<EmptyState
								icon={SquareStackIcon}
								title="No preview deployments yet"
								description="One appears here when a pull request is opened. You can also create one yourself from a branch."
							/>
						) : (
							<div className="grid grid-cols-1 gap-3 @4xl:grid-cols-2">
								{previewDeployments?.map((deployment) => {
									const deploymentUrl = `${deployment.domain?.https ? "https" : "http"}://${deployment.domain?.host}${deployment.domain?.path || "/"}`;
									const status = deployment.previewStatus;
									return (
										<div
											key={deployment.previewDeploymentId}
											className="min-w-0 rounded-lg border border-border/70 p-4"
										>
											<div>
												<div className="mb-2 flex items-start justify-between gap-3">
													<div className="flex items-start gap-3">
														<GitPullRequest className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
														<div>
															<div className="font-medium text-sm">
																{deployment.pullRequestTitle}
															</div>
															<div className="font-mono text-xs text-muted-foreground">
																{deployment.branch}
															</div>
														</div>
													</div>
													<Badge variant="outline" className="gap-2">
														<StatusTooltip
															status={deployment.previewStatus}
															className="size-2"
														/>
														<DateTooltip date={deployment.createdAt} />
													</Badge>
												</div>

												<div className="flex flex-col gap-2 pl-7">
													<a
														href={deploymentUrl}
														target="_blank"
														rel="noreferrer"
														className="flex w-fit max-w-full items-center gap-1.5 text-[13px] text-primary hover:underline"
													>
														<span className="truncate">{deploymentUrl}</span>
														<ExternalLink className="size-3.5 shrink-0" />
													</a>

													<div className="flex flex-wrap gap-2">
														<Button
															variant="outline"
															size="sm"
															className="gap-2"
															onClick={() =>
																window.open(
																	deployment.pullRequestURL ?? undefined,
																	"_blank",
																)
															}
														>
															<GithubIcon className="size-4" />
															Pull request
														</Button>
														<ShowModalLogs
															appName={deployment.appName}
															serverId={data?.serverId || ""}
														>
															<Button
																variant="outline"
																size="sm"
																className="gap-2"
															>
																<FileText className="size-4" />
																Logs
															</Button>
														</ShowModalLogs>

														<ShowDeploymentsModal
															id={deployment.previewDeploymentId}
															type="previewDeployment"
															serverId={data?.serverId || ""}
														>
															<Button
																variant="outline"
																size="sm"
																className="gap-2"
															>
																<SquareStackIcon className="size-4" />
																Deployments
															</Button>
														</ShowDeploymentsModal>

														{canDeploy && (
															<DialogAction
																title="Rebuild preview deployment"
																description="Are you sure you want to rebuild this preview deployment?"
																type="default"
																onClick={async () => {
																	await redeployPreviewDeployment({
																		previewDeploymentId:
																			deployment.previewDeploymentId,
																	})
																		.then(() => {
																			toast.success(
																				"Preview deployment rebuild started",
																			);
																			refetchPreviewDeployments();
																		})
																		.catch(() => {
																			toast.error(
																				"Error rebuilding preview deployment",
																			);
																		});
																}}
															>
																<Button
																	variant="outline"
																	size="sm"
																	isLoading={status === "running"}
																	className="gap-2"
																>
																	<TooltipProvider>
																		<Tooltip>
																			<TooltipTrigger asChild>
																				<div className="flex items-center gap-2">
																					<Hammer className="size-4" />
																					Rebuild
																				</div>
																			</TooltipTrigger>
																			<TooltipContent
																				sideOffset={5}
																				className="z-60"
																			>
																				<p>
																					Rebuild the preview deployment without
																					downloading new code
																				</p>
																			</TooltipContent>
																		</Tooltip>
																	</TooltipProvider>
																</Button>
															</DialogAction>
														)}

														{canAddDomain && (
															<AddPreviewDomain
																previewDeploymentId={`${deployment.previewDeploymentId}`}
																domainId={deployment.domain?.domainId}
															>
																<Button
																	variant="ghost"
																	size="icon"
																	aria-label="Edit preview domain"
																>
																	<PenSquare className="size-4" />
																</Button>
															</AddPreviewDomain>
														)}
														{canCancel && (
															<DialogAction
																title="Delete preview"
																description="Are you sure you want to delete this preview?"
																onClick={() =>
																	handleDeletePreviewDeployment(
																		deployment.previewDeploymentId,
																	)
																}
															>
																<Button
																	variant="ghost"
																	size="icon"
																	isLoading={isPending}
																	className="hover:text-destructive"
																	aria-label="Delete preview"
																>
																	<Trash2 className="size-4" />
																</Button>
															</DialogAction>
														)}
													</div>
												</div>
											</div>
										</div>
									);
								})}
							</div>
						)}
					</>
				) : (
					<EmptyState
						icon={SquareStackIcon}
						title="Preview deployments are off"
						description="Turn them on to get a deployment for each pull request."
						action={
							canConfigure && (
								<ShowPreviewSettings applicationId={applicationId} />
							)
						}
					/>
				)}
			</CardContent>
		</Card>
	);
};
