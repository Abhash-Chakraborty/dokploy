import { useNavigate } from "@tanstack/react-router";
import {
	Ban,
	CheckCircle2,
	Hammer,
	RefreshCcw,
	Rocket,
	Terminal,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { NoCacheOption } from "~/components/abhash/builds/no-cache-option";
import {
	isFreezeError,
	toastDeployOutcome,
} from "~/components/abhash/deploys/outcome";
import { OverrideFreezeDialog } from "~/components/abhash/deploys/override-freeze";
import { PromoteDialog } from "~/components/abhash/deploys/promote-dialog";
import { ShowBuildChooseForm } from "~/components/dashboard/application/build/show";
import { ShowProviderForm } from "~/components/dashboard/application/general/generic/show";
import { DialogAction } from "~/components/shared/dialog-action";
import { ReadOnlyNote } from "~/components/shared/read-only";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { Switch } from "~/components/ui/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { usePermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";
import { DockerTerminalModal } from "../../settings/web-server/docker-terminal-modal";

interface Props {
	applicationId: string;
}

export const ShowGeneralApplication = ({ applicationId }: Props) => {
	const navigate = useNavigate();
	const { data: permissions } = usePermissions();
	const canDeploy = permissions?.deployment.create ?? false;
	const canUpdateService = permissions?.service.create ?? false;
	const { data, refetch } = api.application.one.useQuery(
		{
			applicationId,
		},
		{ enabled: !!applicationId },
	);
	const { mutateAsync: update } = api.application.update.useMutation();
	const { mutateAsync: start, isPending: isStarting } =
		api.application.start.useMutation();
	const { mutateAsync: stop, isPending: isStopping } =
		api.application.stop.useMutation();

	const { mutateAsync: deploy } = api.application.deploy.useMutation();

	const { mutateAsync: reload, isPending: isReloading } =
		api.application.reload.useMutation();

	const { mutateAsync: redeploy } = api.application.redeploy.useMutation();
	const [noCache, setNoCache] = useState(false);
	const { data: auth } = api.user.get.useQuery();
	const isAdmin = auth?.role === "owner" || auth?.role === "admin";
	const [frozen, setFrozen] = useState<string | null>(null);
	const deployFailed = (error: unknown, fallback: string) => {
		if (isFreezeError(error)) {
			const message = (error as Error).message;
			toast.error(message, {
				...(isAdmin && {
					action: { label: "Override", onClick: () => setFrozen(message) },
				}),
			});
			return;
		}
		toast.error(error instanceof Error ? error.message : fallback);
	};
	// Clean cache already skips the cache on every build, and images pulled from a registry aren't built.
	const noCacheOption = (id: string) =>
		data && !data.cleanCache && data.sourceType !== "docker" ? (
			<NoCacheOption id={id} checked={noCache} onCheckedChange={setNoCache} />
		) : undefined;

	return (
		<>
			{/* The preview beside it is only shown to people who can read deployments. */}
			<Card span={permissions?.deployment.read ? 4 : 12}>
				<CardHeader>
					<CardTitle>Deploy</CardTitle>
					<CardDescription>
						Build and run this application, or open a shell in its container.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-wrap items-center gap-2">
					{!canDeploy && <ReadOnlyNote />}
					<TooltipProvider delayDuration={0} disableHoverableContent={false}>
						{canDeploy && (
							<DialogAction
								title="Deploy application"
								description="Are you sure you want to deploy this application?"
								type="default"
								extra={noCacheOption("deploy-no-cache")}
								onClick={async () => {
									const once = noCache;
									setNoCache(false);
									await deploy({
										applicationId: applicationId,
										noCache: once || undefined,
									})
										.then((result) => {
											toastDeployOutcome(result, "Deploy queued");
											refetch();
											navigate({
												to: "/dashboard/project/$projectId/environment/$environmentId/services/application/$applicationId",
												params: {
													projectId: data?.environment.projectId ?? "",
													environmentId: data?.environmentId ?? "",
													applicationId,
												},
												search: { tab: "deployments" },
											});
										})
										.catch((error) => {
											deployFailed(error, "Error deploying application");
										});
								}}
							>
								<Button
									variant="default"
									isLoading={data?.applicationStatus === "running"}
									data-agent-id="service:deploy"
								>
									<Tooltip>
										<TooltipTrigger asChild>
											<div className="flex items-center gap-1.5">
												<Rocket className="size-4" />
												Deploy
											</div>
										</TooltipTrigger>
										<TooltipContent sideOffset={5} className="z-60">
											<p>
												Downloads the source code and performs a complete build
											</p>
										</TooltipContent>
									</Tooltip>
								</Button>
							</DialogAction>
						)}
						{canDeploy && (
							<DialogAction
								title="Reload application"
								description="Are you sure you want to reload this application?"
								type="default"
								onClick={async () => {
									await reload({
										applicationId: applicationId,
										appName: data?.appName || "",
									})
										.then(() => {
											toast.success("Application reloaded successfully");
											refetch();
										})
										.catch(() => {
											toast.error("Error reloading application");
										});
								}}
							>
								<Button variant="secondary" isLoading={isReloading}>
									<Tooltip>
										<TooltipTrigger asChild>
											<div className="flex items-center gap-1.5">
												<RefreshCcw className="size-4" />
												Reload
											</div>
										</TooltipTrigger>
										<TooltipContent sideOffset={5} className="z-60">
											<p>Reload the application without rebuilding it</p>
										</TooltipContent>
									</Tooltip>
								</Button>
							</DialogAction>
						)}
						{canDeploy && (
							<DialogAction
								title="Rebuild application"
								description="Are you sure you want to rebuild this application?"
								type="default"
								extra={noCacheOption("rebuild-no-cache")}
								onClick={async () => {
									const once = noCache;
									setNoCache(false);
									await redeploy({
										applicationId: applicationId,
										noCache: once || undefined,
									})
										.then((result) => {
											toastDeployOutcome(result, "Rebuild queued");
											refetch();
										})
										.catch((error) => {
											deployFailed(error, "Error rebuilding application");
										});
								}}
							>
								<Button
									variant="secondary"
									isLoading={data?.applicationStatus === "running"}
								>
									<Tooltip>
										<TooltipTrigger asChild>
											<div className="flex items-center gap-1.5">
												<Hammer className="size-4" />
												Rebuild
											</div>
										</TooltipTrigger>
										<TooltipContent sideOffset={5} className="z-60">
											<p>
												Only rebuilds the application without downloading new
												code
											</p>
										</TooltipContent>
									</Tooltip>
								</Button>
							</DialogAction>
						)}
						{canDeploy && <PromoteDialog applicationId={applicationId} />}

						{canDeploy && data?.applicationStatus === "idle" ? (
							<DialogAction
								title="Start application"
								description="Are you sure you want to start this application?"
								type="default"
								onClick={async () => {
									await start({
										applicationId: applicationId,
									})
										.then(() => {
											toast.success("Application started successfully");
											refetch();
										})
										.catch(() => {
											toast.error("Error starting application");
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
												Start the application (requires a previous successful
												build)
											</p>
										</TooltipContent>
									</Tooltip>
								</Button>
							</DialogAction>
						) : canDeploy ? (
							<DialogAction
								title="Stop application"
								description="Are you sure you want to stop this application?"
								onClick={async () => {
									await stop({
										applicationId: applicationId,
									})
										.then(() => {
											toast.success("Application stopped successfully");
											refetch();
										})
										.catch(() => {
											toast.error("Error stopping application");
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
											<p>Stop the currently running application</p>
										</TooltipContent>
									</Tooltip>
								</Button>
							</DialogAction>
						) : null}
					</TooltipProvider>
					{frozen && (
						<OverrideFreezeDialog
							open={!!frozen}
							onOpenChange={(open) => !open && setFrozen(null)}
							title="Deploy during the freeze"
							freezeMessage={`${frozen}.`}
							target={{
								kind: "service",
								serviceType: "application",
								serviceId: applicationId,
							}}
						/>
					)}
					{permissions?.envVars.read && (
						<DockerTerminalModal
							appName={data?.appName || ""}
							serverId={data?.serverId || ""}
							serviceId={applicationId}
						>
							<Button variant="outline">
								<Terminal className="size-4" />
								Open terminal
							</Button>
						</DockerTerminalModal>
					)}
					{canUpdateService && (
						<div className="flex w-full items-center gap-5 border-t border-border/60 pt-3">
							<label
								htmlFor="autodeploy-switch"
								className="flex items-center gap-2 text-[13px] font-medium"
							>
								<Switch
									id="autodeploy-switch"
									aria-label="Toggle autodeploy"
									checked={data?.autoDeploy || false}
									onCheckedChange={async (enabled) => {
										await update({
											applicationId,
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
							<label
								htmlFor="clean-cache-switch"
								className="flex items-center gap-2 text-[13px] font-medium"
							>
								<Switch
									id="clean-cache-switch"
									aria-label="Toggle clean cache"
									checked={data?.cleanCache || false}
									onCheckedChange={async (enabled) => {
										await update({
											applicationId,
											cleanCache: enabled,
										})
											.then(async () => {
												toast.success("Clean cache updated");
												await refetch();
											})
											.catch(() => {
												toast.error("Error updating clean cache");
											});
									}}
								/>
								Clean cache
							</label>
						</div>
					)}
				</CardContent>
			</Card>
			<ShowProviderForm applicationId={applicationId} />
			<ShowBuildChooseForm applicationId={applicationId} />
		</>
	);
};
