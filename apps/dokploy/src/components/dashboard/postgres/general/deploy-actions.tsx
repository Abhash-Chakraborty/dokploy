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
	postgresId: string;
}

export const PostgresDeployActions = ({ postgresId }: Props) => {
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canDeploy = permissions?.deployment.create ?? false;
	const { data, refetch } = api.postgres.one.useQuery(
		{
			postgresId,
		},
		{ enabled: !!postgresId },
	);

	const { mutateAsync: reload } = api.postgres.reload.useMutation();
	const { mutateAsync: stop } = api.postgres.stop.useMutation();
	const { mutateAsync: start } = api.postgres.start.useMutation();

	const [isDrawerOpen, setIsDrawerOpen] = useState(false);
	const [filteredLogs, setFilteredLogs] = useState<LogLine[]>([]);
	const [isDeploying, setIsDeploying] = useState(false);
	api.postgres.deployWithLogs.useSubscription(
		{
			postgresId,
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
		title: "Deploy PostgreSQL",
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
		title: "Reload PostgreSQL",
		description: "Restart the container without pulling the image again.",
		onConfirm: async () => {
			await reload({
				postgresId,
				appName: data?.appName || "",
			})
				.then(() => {
					toast.success("PostgreSQL reloaded successfully");
					refetch();
				})
				.catch(() => {
					toast.error("Error reloading PostgreSQL");
				});
		},
	};

	const startAction: DeployMenuAction = {
		key: "start",
		label: "Start",
		icon: CheckCircle2,
		title: "Start PostgreSQL",
		description: "Start the database from its last successful setup.",
		onConfirm: async () => {
			await start({
				postgresId,
			})
				.then(() => {
					toast.success("PostgreSQL started successfully");
					refetch();
				})
				.catch(() => {
					toast.error("Error starting PostgreSQL");
				});
		},
	};

	const stopAction: DeployMenuAction = {
		key: "stop",
		label: "Stop",
		icon: Ban,
		title: "Stop PostgreSQL",
		description: "Stop the container. Its data stays on the volume.",
		destructive: true,
		onConfirm: async () => {
			await stop({
				postgresId,
			})
				.then(() => {
					toast.success("PostgreSQL stopped successfully");
					refetch();
				})
				.catch(() => {
					toast.error("Error stopping PostgreSQL");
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
								serviceId: data?.postgresId,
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
