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
	<p className="text-[13px] text-muted-foreground">
		{[
			`${nodeCount} ${nodeCount === 1 ? "node" : "nodes"}`,
			`${serviceCount} ${serviceCount === 1 ? "service" : "services"}`,
			`${runningContainerCount} running ${runningContainerCount === 1 ? "container" : "containers"}`,
			unscheduledCount > 0 ? `${unscheduledCount} with no running tasks` : null,
		]
			.filter(Boolean)
			.join(" · ")}
		{downNodeCount > 0 && (
			<span className="text-destructive">
				{" "}
				· {downNodeCount} {downNodeCount === 1 ? "node" : "nodes"} down or
				drained
			</span>
		)}
	</p>
);
