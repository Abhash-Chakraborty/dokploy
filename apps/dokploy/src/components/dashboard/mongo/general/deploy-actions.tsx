import { Ban, CheckCircle2, RefreshCcw, Rocket } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
	type DeployMenuAction,
	DeploySplitButton,
	deployState,
} from "~/components/abhash/service/deploy-split-button";
import { DrawerLogs } from "~/components/shared/drawer-logs";
import { api } from "~/utils/api";
import { type LogLine, parseLogs } from "../../docker/logs/utils";

interface Props {
	mongoId: string;
}

export const MongoDeployActions = ({ mongoId }: Props) => {
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canDeploy = permissions?.deployment.create ?? false;
	const { data, refetch } = api.mongo.one.useQuery(
		{
			mongoId,
		},
		{ enabled: !!mongoId },
	);

	const { mutateAsync: reload } = api.mongo.reload.useMutation();
	const { mutateAsync: stop } = api.mongo.stop.useMutation();
	const { mutateAsync: start } = api.mongo.start.useMutation();

	const [isDrawerOpen, setIsDrawerOpen] = useState(false);
	const [filteredLogs, setFilteredLogs] = useState<LogLine[]>([]);
	const [isDeploying, setIsDeploying] = useState(false);
	api.mongo.deployWithLogs.useSubscription(
		{
			mongoId,
		},
		{
			enabled: isDeploying,
			onData(log) {
				if (!isDrawerOpen) {
					setIsDrawerOpen(true);
				}

				if (log === "Deployment completed successfully!") {
					setIsDeploying(false);
				}
				const parsedLogs = parseLogs(log);
				setFilteredLogs((prev) => [...prev, ...parsedLogs]);
			},
			onError(error) {
				console.error("Deployment logs error:", error);
				setIsDeploying(false);
			},
		},
	);

	const state = deployState(data?.applicationStatus);

	const deployAction: DeployMenuAction = {
		key: "deploy",
		label: "Deploy",
		icon: Rocket,
		title: "Deploy MongoDB",
		description:
			"Pull the image and start the database with its current settings.",
		onConfirm: async () => {
			setIsDeploying(true);
			await new Promise((resolve) => setTimeout(resolve, 1000));
			refetch();
		},
	};

	const reloadAction: DeployMenuAction = {
		key: "reload",
		label: "Reload",
		icon: RefreshCcw,
		title: "Reload MongoDB",
		description: "Restart the container without pulling the image again.",
		onConfirm: async () => {
			await reload({
				mongoId,
				appName: data?.appName || "",
			})
				.then(() => {
					toast.success("MongoDB reloaded successfully");
					refetch();
				})
				.catch(() => {
					toast.error("Error reloading MongoDB");
				});
		},
	};

	const startAction: DeployMenuAction = {
		key: "start",
		label: "Start",
		icon: CheckCircle2,
		title: "Start MongoDB",
		description: "Start the database from its last successful setup.",
		onConfirm: async () => {
			await start({
				mongoId,
			})
				.then(() => {
					toast.success("MongoDB started successfully");
					refetch();
				})
				.catch(() => {
					toast.error("Error starting MongoDB");
				});
		},
	};

	const stopAction: DeployMenuAction = {
		key: "stop",
		label: "Stop",
		icon: Ban,
		title: "Stop MongoDB",
		description: "Stop the container. Its data stays on the volume.",
		destructive: true,
		onConfirm: async () => {
			await stop({
				mongoId,
			})
				.then(() => {
					toast.success("MongoDB stopped successfully");
					refetch();
				})
				.catch(() => {
					toast.error("Error stopping MongoDB");
				});
		},
	};

	const actions: DeployMenuAction[] = !canDeploy
		? []
		: state === "running" || state === "failed"
			? [reloadAction, stopAction]
			: state === "stopped"
				? [startAction]
				: [];

	return (
		<>
			<DeploySplitButton
				deploy={canDeploy ? deployAction : undefined}
				deploying={state === "deploying" || isDeploying}
				actions={actions}
				terminal={
					state === "running" || state === "failed"
						? {
								appName: data?.appName || "",
								serverId: data?.serverId,
								serviceId: data?.mongoId,
							}
						: undefined
				}
			/>
			<DrawerLogs
				isOpen={isDrawerOpen}
				onClose={() => {
					setIsDrawerOpen(false);
					setFilteredLogs([]);
					setIsDeploying(false);
					refetch();
				}}
				filteredLogs={filteredLogs}
			/>
		</>
	);
};
