import { Box, Loader2, MoreHorizontal, RefreshCw } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { toast } from "sonner";
import { ShowContainerConfig } from "~/components/dashboard/docker/config/show-container-config";
import { ShowContainerMounts } from "~/components/dashboard/docker/mounts/show-container-mounts";
import { ShowContainerNetworks } from "~/components/dashboard/docker/networks/show-container-networks";
import { DockerTerminalModal } from "~/components/dashboard/docker/terminal/docker-terminal-modal";
import { Bento, EmptyState, StatTile } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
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
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { usePermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";

function ContainerStats({ states }: { states: string[] }) {
	const running = states.filter((state) => state === "running").length;
	const restarting = states.filter((state) => state === "restarting").length;
	return (
		<Bento>
			<StatTile label="Containers" value={states.length} />
			<StatTile label="Running" value={running} />
			<StatTile label="Restarting" value={restarting} />
			<StatTile
				label="Not running"
				value={states.length - running - restarting}
			/>
		</Bento>
	);
}

const DockerLogsId = lazy(() =>
	import("~/components/dashboard/docker/logs/docker-logs-id").then((e) => ({
		default: e.DockerLogsId,
	})),
);

interface Props {
	appName: string;
	serverId?: string;
	appType: "stack" | "docker-compose";
	serviceId?: string;
}

export const ShowComposeContainers = ({
	appName,
	appType,
	serverId,
	serviceId,
}: Props) => {
	const { data, isPending, refetch } =
		api.docker.getContainersByAppNameMatch.useQuery(
			{
				appName,
				appType,
				serverId,
			},
			{
				enabled: !!appName,
			},
		);

	return (
		<Card>
			<CardHeader>
				<CardTitle>Containers</CardTitle>
				<CardDescription>
					Inspect each container in this compose and run basic lifecycle
					actions.
				</CardDescription>
				<CardAction>
					<Button
						variant="outline"
						size="icon"
						aria-label="Refresh containers"
						onClick={() => refetch()}
						disabled={isPending}
					>
						<RefreshCw
							className={`h-4 w-4 ${isPending ? "animate-spin" : ""}`}
						/>
					</Button>
				</CardAction>
			</CardHeader>
			<CardContent>
				{isPending ? (
					<ListSkeleton rowHeight={53} columns={5} />
				) : !data || data.length === 0 ? (
					<EmptyState
						icon={Box}
						title="No containers"
						description="Deploy the compose to see its containers here."
					/>
				) : (
					<div className="flex flex-col gap-4">
						<ContainerStats states={data.map((container) => container.state)} />
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Name</TableHead>
									<TableHead>State</TableHead>
									<TableHead>Status</TableHead>
									{appType === "stack" && <TableHead>Node</TableHead>}
									<TableHead>Container ID</TableHead>
									<TableHead className="text-right" />
								</TableRow>
							</TableHeader>
							<TableBody>
								{data.map((container) => (
									<ContainerRow
										key={container.name}
										container={container}
										appType={appType}
										serverId={serverId}
										serviceId={serviceId}
										onActionComplete={() => refetch()}
									/>
								))}
							</TableBody>
						</Table>
					</div>
				)}
			</CardContent>
		</Card>
	);
};

interface ContainerRowProps {
	container: {
		containerId: string;
		name: string;
		state: string;
		status: string;
		node?: string;
	};
	appType: "stack" | "docker-compose";
	serverId?: string;
	serviceId?: string;
	onActionComplete: () => void;
}

const ContainerRow = ({
	container,
	appType,
	serverId,
	serviceId,
	onActionComplete,
}: ContainerRowProps) => {
	const [logsOpen, setLogsOpen] = useState(false);
	const [actionLoading, setActionLoading] = useState<string | null>(null);

	const { data: permissions } = usePermissions();
	const canDeploy = !!permissions?.deployment.create;
	const canShell = !!permissions?.envVars.read;
	const canLogs = !!permissions?.logs.read;
	// Checked against this compose, so deploy rights on it are enough.
	const containerAction = api.serviceScope.containerAction.useMutation();

	const handleAction = async (
		action: "restart" | "start" | "stop" | "kill",
	) => {
		if (!serviceId) return;
		setActionLoading(action);
		try {
			await containerAction.mutateAsync({
				composeId: serviceId,
				containerId: container.containerId,
				action,
			});
			toast.success(`Container ${action} successfully`);
			onActionComplete();
		} catch (error) {
			toast.error(
				`Failed to ${action} container: ${error instanceof Error ? error.message : "Unknown error"}`,
			);
		} finally {
			setActionLoading(null);
		}
	};

	return (
		<TableRow>
			<TableCell className="font-medium">{container.name}</TableCell>
			<TableCell>
				<Badge
					variant={
						container.state === "running"
							? "default"
							: [
										"exited",
										"pending",
										"preparing",
										"starting",
										"ready",
									].includes(container.state)
								? "secondary"
								: "destructive"
					}
				>
					{container.state}
				</Badge>
			</TableCell>
			<TableCell>{container.status}</TableCell>
			{appType === "stack" && <TableCell>{container.node || "-"}</TableCell>}
			<TableCell className="font-mono text-sm text-muted-foreground">
				{container.containerId || "-"}
			</TableCell>
			<TableCell className="text-right">
				{!container.containerId || !serviceId ? null : (
					<Dialog open={logsOpen} onOpenChange={setLogsOpen}>
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button
									variant="ghost"
									className="h-8 w-8 p-0"
									aria-label="Container actions"
								>
									{actionLoading ? (
										<Loader2 className="h-4 w-4 animate-spin" />
									) : (
										<MoreHorizontal className="h-4 w-4" />
									)}
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								<DropdownMenuLabel>Actions</DropdownMenuLabel>
								{canLogs && (
									<DialogTrigger asChild>
										<DropdownMenuItem
											className="cursor-pointer"
											onSelect={(e) => e.preventDefault()}
										>
											View Logs
										</DropdownMenuItem>
									</DialogTrigger>
								)}
								<ShowContainerConfig
									containerId={container.containerId}
									serverId={serverId || ""}
									composeId={serviceId}
								/>
								<ShowContainerMounts
									containerId={container.containerId}
									serverId={serverId || ""}
									composeId={serviceId}
								/>
								<ShowContainerNetworks
									containerId={container.containerId}
									serverId={serverId || ""}
									composeId={serviceId}
								/>
								{canShell && (
									<DockerTerminalModal
										containerId={container.containerId}
										serverId={serverId || ""}
										serviceId={serviceId}
									>
										Terminal
									</DockerTerminalModal>
								)}
								{canDeploy && (
									<>
										<DropdownMenuSeparator />
										<DropdownMenuItem
											className="cursor-pointer"
											disabled={actionLoading !== null}
											onClick={() => handleAction("restart")}
										>
											Restart
										</DropdownMenuItem>
										<DropdownMenuItem
											className="cursor-pointer"
											disabled={actionLoading !== null}
											onClick={() => handleAction("start")}
										>
											Start
										</DropdownMenuItem>
										<DropdownMenuItem
											className="cursor-pointer"
											disabled={actionLoading !== null}
											onClick={() => handleAction("stop")}
										>
											Stop
										</DropdownMenuItem>
										<DropdownMenuItem
											className="cursor-pointer text-red-500 focus:text-red-600"
											disabled={actionLoading !== null}
											onClick={() => handleAction("kill")}
										>
											Kill
										</DropdownMenuItem>
									</>
								)}
							</DropdownMenuContent>
						</DropdownMenu>
						<DialogContent className="sm:max-w-7xl">
							<DialogHeader>
								<DialogTitle>View Logs</DialogTitle>
								<DialogDescription>Logs for {container.name}</DialogDescription>
							</DialogHeader>
							<div className="flex flex-col gap-4 pt-2.5">
								<Suspense>
									<DockerLogsId
										containerId={container.containerId}
										serverId={serverId}
										runType="native"
										serviceId={serviceId}
									/>
								</Suspense>
							</div>
						</DialogContent>
					</Dialog>
				)}
			</TableCell>
		</TableRow>
	);
};
