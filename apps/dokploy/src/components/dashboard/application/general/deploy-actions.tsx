import { useNavigate } from "@tanstack/react-router";
import { Ban, CheckCircle2, Hammer, RefreshCcw, Rocket } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { NoCacheOption } from "~/components/abhash/builds/no-cache-option";
import {
	type DeployMenuAction,
	DeploySplitButton,
	deployState,
} from "~/components/abhash/service/deploy-split-button";
import { DropdownMenuCheckboxItem } from "~/components/ui/dropdown-menu";
import { api } from "~/utils/api";

interface Props {
	applicationId: string;
}

export const ApplicationDeployActions = ({ applicationId }: Props) => {
	const navigate = useNavigate();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canDeploy = permissions?.deployment.create ?? false;
	const canUpdateService = permissions?.service.create ?? false;
	const { data, refetch } = api.application.one.useQuery(
		{
			applicationId,
		},
		{ enabled: !!applicationId },
	);
	const { data: deployments } = api.deployment.allByType.useQuery(
		{ id: applicationId, type: "application" },
		{ enabled: !!permissions?.deployment.read },
	);
	const { mutateAsync: update } = api.application.update.useMutation();
	const { mutateAsync: start } = api.application.start.useMutation();
	const { mutateAsync: stop } = api.application.stop.useMutation();
	const { mutateAsync: deploy } = api.application.deploy.useMutation();
	const { mutateAsync: reload } = api.application.reload.useMutation();
	const { mutateAsync: redeploy } = api.application.redeploy.useMutation();
	const [noCache, setNoCache] = useState(false);
	// Clean cache already skips the cache on every build, and images pulled from a registry aren't built.
	const noCacheOption = (id: string) =>
		data && !data.cleanCache && data.sourceType !== "docker" ? (
			<NoCacheOption id={id} checked={noCache} onCheckedChange={setNoCache} />
		) : undefined;

	const state = deployState(data?.applicationStatus, deployments);

	const deployAction: DeployMenuAction = {
		key: "deploy",
		label: "Deploy",
		icon: Rocket,
		title: "Deploy application",
		description: "Pull the source code, build it and start the new version.",
		extra: noCacheOption("deploy-no-cache"),
		onConfirm: async () => {
			const once = noCache;
			setNoCache(false);
			await deploy({
				applicationId: applicationId,
				noCache: once || undefined,
			})
				.then(() => {
					toast.success("Application deployed successfully");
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
				.catch(() => {
					toast.error("Error deploying application");
				});
		},
	};

	const reloadAction: DeployMenuAction = {
		key: "reload",
		label: "Reload",
		icon: RefreshCcw,
		title: "Reload application",
		description: "Restart the running containers without building again.",
		onConfirm: async () => {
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
		},
	};

	const rebuildAction: DeployMenuAction = {
		key: "rebuild",
		label: "Rebuild",
		icon: Hammer,
		title: "Rebuild application",
		description: "Build the current code again without pulling new commits.",
		extra: noCacheOption("rebuild-no-cache"),
		onConfirm: async () => {
			const once = noCache;
			setNoCache(false);
			await redeploy({
				applicationId: applicationId,
				noCache: once || undefined,
			})
				.then(() => {
					toast.success("Application rebuilt successfully");
					refetch();
				})
				.catch(() => {
					toast.error("Error rebuilding application");
				});
		},
	};

	const startAction: DeployMenuAction = {
		key: "start",
		label: "Start",
		icon: CheckCircle2,
		title: "Start application",
		description: "Start the last successful build.",
		onConfirm: async () => {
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
		},
	};

	const stopAction: DeployMenuAction = {
		key: "stop",
		label: "Stop",
		icon: Ban,
		title: "Stop application",
		description: "Stop the running containers. Deploy or Start brings it back.",
		destructive: true,
		onConfirm: async () => {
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
		},
	};

	const actions: DeployMenuAction[] = !canDeploy
		? []
		: state === "running" || state === "failed"
			? [reloadAction, rebuildAction, stopAction]
			: state === "stopped"
				? [startAction, rebuildAction]
				: [];

	const toggle = async (
		field: "autoDeploy" | "cleanCache",
		enabled: boolean,
		label: string,
	) => {
		await update({ applicationId, [field]: enabled })
			.then(async () => {
				toast.success(`${label} updated`);
				await refetch();
			})
			.catch(() => {
				toast.error(`Error updating ${label.toLowerCase()}`);
			});
	};

	return (
		<DeploySplitButton
			deploy={canDeploy ? deployAction : undefined}
			deploying={state === "deploying"}
			actions={actions}
			terminal={
				state === "running" || state === "failed"
					? {
							appName: data?.appName || "",
							serverId: data?.serverId,
							serviceId: applicationId,
						}
					: undefined
			}
			settings={
				canUpdateService ? (
					<>
						<DropdownMenuCheckboxItem
							checked={data?.autoDeploy || false}
							onCheckedChange={(enabled) =>
								toggle("autoDeploy", enabled, "Autodeploy")
							}
						>
							Autodeploy on push
						</DropdownMenuCheckboxItem>
						<DropdownMenuCheckboxItem
							checked={data?.cleanCache || false}
							onCheckedChange={(enabled) =>
								toggle("cleanCache", enabled, "Clean cache")
							}
						>
							Build without cache
						</DropdownMenuCheckboxItem>
					</>
				) : undefined
			}
		/>
	);
};
