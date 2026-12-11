import { useNavigate } from "@tanstack/react-router";
import { Ban, CheckCircle2, Hammer, Rocket } from "lucide-react";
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
	const { data: deployments } = api.deployment.allByType.useQuery(
		{ id: composeId, type: "compose" },
		{ enabled: !!permissions?.deployment.read },
	);
	const { mutateAsync: update } = api.compose.update.useMutation();
	const { mutateAsync: deploy } = api.compose.deploy.useMutation();
	const { mutateAsync: redeploy } = api.compose.redeploy.useMutation();
	const [noCache, setNoCache] = useState(false);
	// Only `docker compose` builds here; a stack deploys prebuilt images.
	const noCacheOption = (id: string) =>
		data?.composeType === "docker-compose" && !data.command?.trim() ? (
			<NoCacheOption id={id} checked={noCache} onCheckedChange={setNoCache} />
		) : undefined;
	const { mutateAsync: start } = api.compose.start.useMutation();
	const { mutateAsync: stop } = api.compose.stop.useMutation();

	const state = deployState(data?.composeStatus, deployments);

	const deployAction: DeployMenuAction = {
		key: "deploy",
		label: "Deploy",
		icon: Rocket,
		title: "Deploy compose",
		description: "Pull the source code, build it and start the new version.",
		extra: noCacheOption("compose-deploy-no-cache"),
		onConfirm: async () => {
			const once = noCache;
			setNoCache(false);
			await deploy({
				composeId: composeId,
				noCache: once || undefined,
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
		},
	};

	const rebuildAction: DeployMenuAction = {
		key: "rebuild",
		label: "Rebuild",
		icon: Hammer,
		title: "Rebuild compose",
		description: "Build the current code again without pulling new commits.",
		extra: noCacheOption("compose-rebuild-no-cache"),
		onConfirm: async () => {
			const once = noCache;
			setNoCache(false);
			await redeploy({
				composeId: composeId,
				noCache: once || undefined,
			})
				.then(() => {
					toast.success("Compose rebuilt successfully");
					refetch();
				})
				.catch(() => {
					toast.error("Error rebuilding compose");
				});
		},
	};

	const startAction: DeployMenuAction = {
		key: "start",
		label: "Start",
		icon: CheckCircle2,
		title: "Start compose",
		description: "Start the last successful build.",
		onConfirm: async () => {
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
		},
	};

	const stopAction: DeployMenuAction = {
		key: "stop",
		label: "Stop",
		icon: Ban,
		title: "Stop compose",
		description: "Stop the running containers. Deploy or Start brings it back.",
		destructive: true,
		onConfirm: async () => {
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
		},
	};

	// Swarm stacks have no start; a redeploy brings them back.
	const canStart = data?.composeType === "docker-compose";
	const actions: DeployMenuAction[] = !canDeploy
		? []
		: state === "running" || state === "failed"
			? [rebuildAction, stopAction]
			: state === "stopped"
				? canStart
					? [startAction, rebuildAction]
					: [rebuildAction]
				: [];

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
							serviceId: data?.composeId,
							appType: data?.composeType || "docker-compose",
						}
					: undefined
			}
			settings={
				canUpdateService ? (
					<DropdownMenuCheckboxItem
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
					>
						Autodeploy on push
					</DropdownMenuCheckboxItem>
				) : undefined
			}
		/>
	);
};
