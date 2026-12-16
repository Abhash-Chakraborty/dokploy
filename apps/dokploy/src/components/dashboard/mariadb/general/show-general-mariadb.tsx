import { Ban, CheckCircle2, RefreshCcw, Rocket, Terminal } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { DrawerLogs } from "~/components/shared/drawer-logs";
import type { TileSpan } from "~/components/shared/layout";
import { ReadOnlyNote } from "~/components/shared/read-only";
import { Button } from "~/components/ui/button";
import {
	Card,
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
import { type LogLine, parseLogs } from "../../docker/logs/utils";
import { DockerTerminalModal } from "../../settings/web-server/docker-terminal-modal";

interface Props {
	mariadbId: string;
	span?: TileSpan;
}

export const ShowGeneralMariadb = ({ mariadbId, span }: Props) => {
	const { data: permissions } = usePermissions();
	const canDeploy = permissions?.deployment.create ?? false;
	const { data, refetch } = api.mariadb.one.useQuery(
		{
			mariadbId,
		},
		{ enabled: !!mariadbId },
	);

	const { mutateAsync: reload, isPending: isReloading } =
		api.mariadb.reload.useMutation();

	const { mutateAsync: start, isPending: isStarting } =
		api.mariadb.start.useMutation();

	const { mutateAsync: stop, isPending: isStopping } =
		api.mariadb.stop.useMutation();

	const [isDrawerOpen, setIsDrawerOpen] = useState(false);
	const [filteredLogs, setFilteredLogs] = useState<LogLine[]>([]);
	const [isDeploying, setIsDeploying] = useState(false);
	api.mariadb.deployWithLogs.useSubscription(
		{
			mariadbId: mariadbId,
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

	return (
		<>
			<Card span={span}>
				<CardHeader>
					<CardTitle>Deploy</CardTitle>
					<CardDescription>
						Start, stop or reload the MariaDB container, or open a shell in it.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-wrap items-center gap-2">
					{!canDeploy && <ReadOnlyNote />}
					{canDeploy && (
						<TooltipProvider delayDuration={0}>
							<DialogAction
								title="Deploy MariaDB"
								description="Are you sure you want to deploy this mariadb?"
								type="default"
								onClick={async () => {
									setIsDeploying(true);
									await new Promise((resolve) => setTimeout(resolve, 1000));
									refetch();
								}}
							>
								<Button
									variant="default"
									isLoading={data?.applicationStatus === "running"}
								>
									<Tooltip>
										<TooltipTrigger asChild>
											<div className="flex items-center gap-1.5">
												<Rocket className="size-4" />
												Deploy
											</div>
										</TooltipTrigger>
										<TooltipContent sideOffset={5} className="z-60">
											<p>Downloads and sets up the MariaDB database</p>
										</TooltipContent>
									</Tooltip>
								</Button>
							</DialogAction>
						</TooltipProvider>
					)}
					{canDeploy && (
						<TooltipProvider delayDuration={0}>
							<DialogAction
								title="Reload MariaDB"
								description="Are you sure you want to reload this mariadb?"
								type="default"
								onClick={async () => {
									await reload({
										mariadbId: mariadbId,
										appName: data?.appName || "",
									})
										.then(() => {
											toast.success("Mariadb reloaded successfully");
											refetch();
										})
										.catch(() => {
											toast.error("Error reloading Mariadb");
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
											<p>Restart the MariaDB service without rebuilding</p>
										</TooltipContent>
									</Tooltip>
								</Button>
							</DialogAction>
						</TooltipProvider>
					)}
					{canDeploy &&
						(data?.applicationStatus === "idle" ? (
							<TooltipProvider delayDuration={0}>
								<DialogAction
									title="Start MariaDB"
									description="Are you sure you want to start this mariadb?"
									type="default"
									onClick={async () => {
										await start({
											mariadbId: mariadbId,
										})
											.then(() => {
												toast.success("Mariadb started successfully");
												refetch();
											})
											.catch(() => {
												toast.error("Error starting Mariadb");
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
													Start the MariaDB database (requires a previous
													successful setup)
												</p>
											</TooltipContent>
										</Tooltip>
									</Button>
								</DialogAction>
							</TooltipProvider>
						) : (
							<TooltipProvider delayDuration={0}>
								<DialogAction
									title="Stop MariaDB"
									description="Are you sure you want to stop this mariadb?"
									onClick={async () => {
										await stop({
											mariadbId: mariadbId,
										})
											.then(() => {
												toast.success("Mariadb stopped successfully");
												refetch();
											})
											.catch(() => {
												toast.error("Error stopping Mariadb");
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
												<p>Stop the currently running MariaDB database</p>
											</TooltipContent>
										</Tooltip>
									</Button>
								</DialogAction>
							</TooltipProvider>
						))}
					{permissions?.envVars.read && (
						<DockerTerminalModal
							appName={data?.appName || ""}
							serviceId={data?.mariadbId}
							serverId={data?.serverId || ""}
						>
							<Button variant="outline">
								<Tooltip>
									<TooltipTrigger asChild>
										<div className="flex items-center gap-1.5">
											<Terminal className="size-4" />
											Open terminal
										</div>
									</TooltipTrigger>
									<TooltipContent sideOffset={5} className="z-60">
										<p>Open a terminal to the MariaDB container</p>
									</TooltipContent>
								</Tooltip>
							</Button>
						</DockerTerminalModal>
					)}
				</CardContent>
			</Card>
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
