import { Settings } from "lucide-react";
import {
	Stat,
	StatStrip,
	StatStripSkeleton,
} from "~/components/dashboard/analytics/observe-ui";
import { AlertBlock } from "~/components/shared/alert-block";
import { Bento, SectionHeader } from "~/components/shared/layout";
import { TileSkeleton } from "~/components/shared/skeletons";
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
				<Bento>
					<StatStripSkeleton count={3} />
					<TileSkeleton span={4} lines={5} />
					<TileSkeleton span={4} lines={5} />
					<TileSkeleton span={4} lines={5} />
				</Bento>
			) : !nodes ? (
				<AlertBlock type="error">Failed to load swarm nodes.</AlertBlock>
			) : (
				<Bento>
					<StatStrip>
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

					{nodes.map((node) => (
						<NodeCard key={node.ID} node={node} serverId={serverId} />
					))}
				</Bento>
			)}
		</section>
	);
}
