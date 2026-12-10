import { useNavigate } from "@tanstack/react-router";
import { Ban, CheckCircle2, RefreshCcw, Rocket, Terminal } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { api } from "~/utils/api";
import { DockerTerminalModal } from "../../settings/web-server/docker-terminal-modal";

interface Props {
	composeId: string;
}
export const ComposeActions = ({ composeId }: Props) => {
	const navigate = useNavigate();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canDeploy = permissions?.deployment.create ?? false;
	const canUpdateService = permissions?.service.create ?? false;
	const { data, refetch } = api.compose.one.useQuery(
		{
			composeId,
		},
		{ enabled: !!composeId },
	);
	const { mutateAsync: update } = api.compose.update.useMutation();
	const { mutateAsync: deploy } = api.compose.deploy.useMutation();
	const { mutateAsync: redeploy } = api.compose.redeploy.useMutation();
	const { mutateAsync: start, isPending: isStarting } =
		api.compose.start.useMutation();
	const { mutateAsync: stop, isPending: isStopping } =
		api.compose.stop.useMutation();
	return (
		<div className="flex flex-wrap items-center gap-2">
			<TooltipProvider delayDuration={0} disableHoverableContent={false}>
				{canDeploy && (
					<DialogAction
						title="Deploy compose"
						description="Are you sure you want to deploy this compose?"
						type="default"
						onClick={async () => {
							await deploy({
								composeId: composeId,
							})
								.then(() => {
									toast.success("Compose deployed successfully");
									refetch();
									navigate({
										to: "/dashboard/project/$projectId/environment/$environmentId/services/compose/$composeId",
										params: {
											projectId: data?.environment.projectId ?? "",
											environmentId: data?.environmentId ?? "",
											composeId,
										},
										search: { tab: "deployments" },
									});
								})
								.catch(() => {
									toast.error("Error deploying compose");
								});
						}}
					>
						<Button
							variant="default"
							isLoading={data?.composeStatus === "running"}
						>
							<Tooltip>
								<TooltipTrigger asChild>
									<div className="flex items-center gap-1.5">
										<Rocket className="size-4" />
										Deploy
									</div>
								</TooltipTrigger>
								<TooltipContent sideOffset={5} className="z-60">
									<p>Downloads the source code and performs a complete build</p>
								</TooltipContent>
							</Tooltip>
						</Button>
					</DialogAction>
				)}
				{canDeploy && (
					<DialogAction
						title="Rebuild compose"
						description="Are you sure you want to rebuild this compose?"
						type="default"
						onClick={async () => {
							await redeploy({
								composeId: composeId,
							})
								.then(() => {
									toast.success("Compose rebuilt successfully");
									refetch();
								})
								.catch(() => {
									toast.error("Error rebuilding compose");
								});
						}}
					>
						<Button
							variant="secondary"
							isLoading={data?.composeStatus === "running"}
						>
							<Tooltip>
								<TooltipTrigger asChild>
									<div className="flex items-center gap-1.5">
										<RefreshCcw className="size-4" />
										Rebuild
									</div>
								</TooltipTrigger>
								<TooltipContent sideOffset={5} className="z-60">
									<p>
										Rebuilds the compose without downloading the source code
									</p>
								</TooltipContent>
							</Tooltip>
						</Button>
					</DialogAction>
				)}
				{canDeploy &&
					(data?.composeType === "docker-compose" &&
					data?.composeStatus === "idle" ? (
						<DialogAction
							title="Start compose"
							description="Are you sure you want to start this compose?"
							type="default"
							onClick={async () => {
								await start({
									composeId: composeId,
								})
									.then(() => {
										toast.success("Compose started successfully");
										refetch();
									})
									.catch(() => {
										toast.error("Error starting compose");
									});
							}}
						>
							<Button variant="secondary" isLoading={isStarting}>
								<Tooltip>
									<TooltipTrigger asChild>
										<div className="flex items-center gap-1.5">
											<CheckCircle2 className="size-4" />
											Start
										</div>
									</TooltipTrigger>
									<TooltipContent sideOffset={5} className="z-60">
										<p>
											Start the compose (requires a previous successful build)
										</p>
									</TooltipContent>
								</Tooltip>
							</Button>
						</DialogAction>
					) : (
						<DialogAction
							title="Stop compose"
							description="Are you sure you want to stop this compose?"
							onClick={async () => {
								await stop({
									composeId: composeId,
								})
									.then(() => {
										toast.success("Compose stopped successfully");
										refetch();
									})
									.catch(() => {
										toast.error("Error stopping compose");
									});
							}}
						>
							<Button variant="danger" isLoading={isStopping}>
								<Tooltip>
									<TooltipTrigger asChild>
										<div className="flex items-center gap-1.5">
											<Ban className="size-4" />
											Stop
										</div>
									</TooltipTrigger>
									<TooltipContent sideOffset={5} className="z-60">
										<p>Stop the currently running compose</p>
									</TooltipContent>
								</Tooltip>
							</Button>
						</DialogAction>
					))}
			</TooltipProvider>
			<DockerTerminalModal
				appName={data?.appName || ""}
				serverId={data?.serverId || ""}
				appType={data?.composeType || "docker-compose"}
				serviceId={data?.composeId}
			>
				<Button variant="outline">
					<Terminal className="size-4" />
					Open terminal
				</Button>
			</DockerTerminalModal>
			{canUpdateService && (
				<label
					htmlFor="autodeploy-switch"
					className="flex items-center gap-2 text-[13px] font-medium sm:ml-2 sm:border-l sm:border-border sm:pl-4"
				>
					<Switch
						id="autodeploy-switch"
						aria-label="Toggle autodeploy"
						checked={data?.autoDeploy || false}
						onCheckedChange={async (enabled) => {
							await update({
								composeId,
								autoDeploy: enabled,
							})
								.then(async () => {
									toast.success("Autodeploy updated");
									await refetch();
								})
								.catch(() => {
									toast.error("Error updating autodeploy");
								});
						}}
					/>
					Autodeploy
				</label>
			)}
		</div>
	);
};
