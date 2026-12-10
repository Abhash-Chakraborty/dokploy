import { Stat, StatStrip } from "~/components/dashboard/analytics/observe-ui";

interface SummaryCardsProps {
	nodeCount: number;
	downNodeCount: number;
	serviceCount: number;
	unscheduledCount: number;
	runningContainerCount: number;
}

export const SummaryCards = ({
	nodeCount,
	downNodeCount,
	serviceCount,
	unscheduledCount,
	runningContainerCount,
}: SummaryCardsProps) => (
	<StatStrip className="grid-cols-1 sm:grid-cols-3 lg:grid-cols-3">
		<Stat
			label="Swarm nodes"
			value={nodeCount}
			caption={
				downNodeCount > 0 ? (
					<span className="text-destructive">
						{downNodeCount} node(s) down or drained
					</span>
				) : undefined
			}
		/>
		<Stat
			label="Services"
			value={serviceCount}
			caption={
				unscheduledCount > 0
					? `${unscheduledCount} with no running tasks`
					: undefined
			}
		/>
		<Stat label="Running containers" value={runningContainerCount} />
	</StatStrip>
);
