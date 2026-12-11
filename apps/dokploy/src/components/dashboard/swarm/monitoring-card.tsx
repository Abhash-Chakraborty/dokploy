import { Settings } from "lucide-react";
import { AlertBlock } from "~/components/shared/alert-block";
import { Bento, SectionHeader } from "~/components/shared/layout";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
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
				description={
					nodes
						? [
								`${totalNodes} ${totalNodes === 1 ? "node" : "nodes"}`,
								`${activeNodes.length} ready`,
								`${managerNodes.length} ${managerNodes.length === 1 ? "manager" : "managers"}`,
							].join(" · ")
						: "Nodes and managers in this Docker Swarm cluster."
				}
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
					<TileSkeleton span={4} lines={5} />
					<TileSkeleton span={4} lines={5} />
					<TileSkeleton span={4} lines={5} />
				</Bento>
			) : !nodes ? (
				<AlertBlock type="error">Failed to load swarm nodes.</AlertBlock>
			) : (
				<Bento>
					{nodes.map((node) => (
						<NodeCard key={node.ID} node={node} serverId={serverId} />
					))}
				</Bento>
			)}
		</section>
	);
}
