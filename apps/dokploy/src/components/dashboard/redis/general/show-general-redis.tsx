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
	redisId: string;
	span?: TileSpan;
}

export const ShowGeneralRedis = ({ redisId, span }: Props) => {
	const { data: permissions } = usePermissions();
	const canDeploy = permissions?.deployment.create ?? false;
	const { data, refetch } = api.redis.one.useQuery(
		{
			redisId,
		},
		{ enabled: !!redisId },
	);

	const { mutateAsync: reload, isPending: isReloading } =
		api.redis.reload.useMutation();
	const { mutateAsync: start, isPending: isStarting } =
		api.redis.start.useMutation();

	const { mutateAsync: stop, isPending: isStopping } =
		api.redis.stop.useMutation();

	const [isDrawerOpen, setIsDrawerOpen] = useState(false);
	const [filteredLogs, setFilteredLogs] = useState<LogLine[]>([]);
	const [isDeploying, setIsDeploying] = useState(false);
	api.redis.deployWithLogs.useSubscription(
		{
			redisId: redisId,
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
						Start, stop or reload the Redis container, or open a shell in it.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-wrap items-center gap-2">
					{!canDeploy && <ReadOnlyNote />}
					<TooltipProvider delayDuration={0}>
						{canDeploy && (
							<DialogAction
								title="Deploy Redis"
								description="Are you sure you want to deploy this redis?"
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
											<p>Downloads and sets up the Redis database</p>
										</TooltipContent>
									</Tooltip>
								</Button>
							</DialogAction>
						)}
						{canDeploy && (
							<DialogAction
								title="Reload Redis"
								description="Are you sure you want to reload this redis?"
								type="default"
								onClick={async () => {
									await reload({
										redisId: redisId,
										appName: data?.appName || "",
									})
										.then(() => {
											toast.success("Redis reloaded successfully");
											refetch();
										})
										.catch(() => {
											toast.error("Error reloading Redis");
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
											<p>Restart the Redis service without rebuilding</p>
										</TooltipContent>
									</Tooltip>
								</Button>
							</DialogAction>
						)}
						{canDeploy &&
							(data?.applicationStatus === "idle" ? (
								<DialogAction
									title="Start Redis"
									description="Are you sure you want to start this redis?"
									type="default"
									onClick={async () => {
										await start({
											redisId: redisId,
										})
											.then(() => {
												toast.success("Redis started successfully");
												refetch();
											})
											.catch(() => {
												toast.error("Error starting Redis");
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
													Start the Redis database (requires a previous
													successful setup)
												</p>
											</TooltipContent>
										</Tooltip>
									</Button>
								</DialogAction>
							) : (
								<DialogAction
									title="Stop Redis"
									description="Are you sure you want to stop this redis?"
									onClick={async () => {
										await stop({
											redisId: redisId,
										})
											.then(() => {
												toast.success("Redis stopped successfully");
												refetch();
											})
											.catch(() => {
												toast.error("Error stopping Redis");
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
												<p>Stop the currently running Redis database</p>
											</TooltipContent>
										</Tooltip>
									</Button>
								</DialogAction>
							))}
					</TooltipProvider>
					{permissions?.envVars.read && (
						<DockerTerminalModal
							appName={data?.appName || ""}
							serviceId={data?.redisId}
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
										<p>Open a terminal to the Redis container</p>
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
