import { Loader2, Settings } from "lucide-react";
import { Stat, StatStrip } from "~/components/dashboard/analytics/observe-ui";
import { AlertBlock } from "~/components/shared/alert-block";
import { SectionHeader } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { api } from "~/utils/api";
import { NodeCard } from "./details/details-card";

interface Props {
	serverId?: string;
}

export default function SwarmMonitorCard({ serverId }: Props) {
	const { data: nodes, isPending } = api.swarm.getNodes.useQuery({
		serverId,
	});

	const totalNodes = nodes?.length ?? 0;
	const activeNodes = nodes?.filter((node) => node.Status === "Ready") ?? [];
	const managerNodes =
		nodes?.filter(
			(node) =>
				node.ManagerStatus === "Leader" || node.ManagerStatus === "Reachable",
		) ?? [];

	return (
		<section className="flex w-full flex-col gap-4">
			<SectionHeader
				title="Swarm"
				description="Nodes and managers in this Docker Swarm cluster."
				actions={
					!serverId && (
						<Button
							variant="outline"
							onClick={() =>
								window.location.replace(
									"/dashboard/docker?tab=swarm&subtab=nodes",
								)
							}
						>
							<Settings className="size-4" />
							Manage cluster
						</Button>
					)
				}
			/>

			{isPending ? (
				<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Loading
				</div>
			) : !nodes ? (
				<AlertBlock type="error">Failed to load swarm nodes.</AlertBlock>
			) : (
				<>
					<StatStrip className="grid-cols-1 sm:grid-cols-3 lg:grid-cols-3">
						<Stat label="Total nodes" value={totalNodes} />
						<Stat
							label="Active nodes"
							badge={<Badge variant="green">Online</Badge>}
							value={
								<TooltipProvider>
									<Tooltip>
										<TooltipTrigger>
											{activeNodes.length} / {totalNodes}
										</TooltipTrigger>
										<TooltipContent>
											<div className="max-h-48 overflow-y-auto">
												{activeNodes.map((node) => (
													<div
														key={node.ID}
														className="flex items-center gap-2"
													>
														{node.Hostname}
													</div>
												))}
											</div>
										</TooltipContent>
									</Tooltip>
								</TooltipProvider>
							}
						/>
						<Stat
							label="Manager nodes"
							badge={<Badge variant="green">Online</Badge>}
							value={
								<TooltipProvider>
									<Tooltip>
										<TooltipTrigger>
											{managerNodes.length} / {totalNodes}
										</TooltipTrigger>
										<TooltipContent>
											<div className="max-h-48 overflow-y-auto">
												{managerNodes.map((node) => (
													<div
														key={node.ID}
														className="flex items-center gap-2"
													>
														{node.Hostname}
													</div>
												))}
											</div>
										</TooltipContent>
									</Tooltip>
								</TooltipProvider>
							}
						/>
					</StatStrip>

					<div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
						{nodes.map((node) => (
							<NodeCard key={node.ID} node={node} serverId={serverId} />
						))}
					</div>
				</>
			)}
		</section>
	);
}
