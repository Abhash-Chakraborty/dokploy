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
	libsqlId: string;
	span?: TileSpan;
}

export const ShowGeneralLibsql = ({ libsqlId, span }: Props) => {
	const { data: permissions } = usePermissions();
	const canDeploy = permissions?.deployment.create ?? false;
	const { data, refetch } = api.libsql.one.useQuery(
		{
			libsqlId,
		},
		{ enabled: !!libsqlId },
	);

	const { mutateAsync: reload, isPending: isReloading } =
		api.libsql.reload.useMutation();

	const { mutateAsync: start, isPending: isStarting } =
		api.libsql.start.useMutation();

	const { mutateAsync: stop, isPending: isStopping } =
		api.libsql.stop.useMutation();

	const [isDrawerOpen, setIsDrawerOpen] = useState(false);
	const [filteredLogs, setFilteredLogs] = useState<LogLine[]>([]);
	const [isDeploying, setIsDeploying] = useState(false);
	api.libsql.deployWithLogs.useSubscription(
		{
			libsqlId: libsqlId,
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
						Start, stop or reload the libSQL container, or open a shell in it.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-wrap items-center gap-2">
					{!canDeploy && <ReadOnlyNote />}
					{canDeploy && (
						<>
							<TooltipProvider delayDuration={0}>
								<DialogAction
									title="Deploy libSQL"
									description="Are you sure you want to deploy this Libsql?"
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
												<p>Downloads and sets up the Libsql database</p>
											</TooltipContent>
										</Tooltip>
									</Button>
								</DialogAction>
							</TooltipProvider>
							<TooltipProvider delayDuration={0}>
								<DialogAction
									title="Reload libSQL"
									description="Are you sure you want to reload this libsql?"
									type="default"
									onClick={async () => {
										await reload({
											libsqlId: libsqlId,
											appName: data?.appName || "",
										})
											.then(() => {
												toast.success("Libsql reloaded successfully");
												refetch();
											})
											.catch(() => {
												toast.error("Error reloading Libsql");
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
												<p>Restart the Libsql service without rebuilding</p>
											</TooltipContent>
										</Tooltip>
									</Button>
								</DialogAction>
							</TooltipProvider>
							{data?.applicationStatus === "idle" ? (
								<TooltipProvider delayDuration={0}>
									<DialogAction
										title="Start libSQL"
										description="Are you sure you want to start this Libsql?"
										type="default"
										onClick={async () => {
											await start({
												libsqlId: libsqlId,
											})
												.then(() => {
													toast.success("Libsql started successfully");
													refetch();
												})
												.catch(() => {
													toast.error("Error starting Libsql");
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
														Start the Libsql database (requires a previous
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
										title="Stop libSQL"
										description="Are you sure you want to stop this Libsql?"
										onClick={async () => {
											await stop({
												libsqlId: libsqlId,
											})
												.then(() => {
													toast.success("Libsql stopped successfully");
													refetch();
												})
												.catch(() => {
													toast.error("Error stopping Libsql");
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
													<p>Stop the currently running Libsql database</p>
												</TooltipContent>
											</Tooltip>
										</Button>
									</DialogAction>
								</TooltipProvider>
							)}
						</>
					)}
					{permissions?.envVars.read && (
						<DockerTerminalModal
							appName={data?.appName || ""}
							serviceId={data?.libsqlId}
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
										<p>Open a terminal to the Libsql container</p>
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
