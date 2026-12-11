import { RefreshCw } from "lucide-react";
import { useMemo } from "react";
import { Cell, Label, Pie, PieChart } from "recharts";
import {
	ChartFrame,
	ChartSkeleton,
	PLOT_CLASS,
	Reading,
} from "~/components/dashboard/analytics/observe-ui";
import { Button } from "~/components/ui/button";
import {
	type ChartConfig,
	ChartContainer,
	ChartLegend,
	ChartLegendContent,
	ChartTooltip,
	ChartTooltipContent,
} from "~/components/ui/chart";
import { api } from "~/utils/api";

const TYPE_TO_KEY: Record<string, string> = {
	Images: "images",
	Containers: "containers",
	"Local Volumes": "volumes",
	"Build Cache": "buildCache",
};

const chartConfig = {
	value: {
		label: "Size",
	},
	images: {
		label: "Images",
		color: "hsl(var(--chart-1))",
	},
	containers: {
		label: "Containers",
		color: "hsl(var(--chart-2))",
	},
	volumes: {
		label: "Volumes",
		color: "hsl(var(--chart-3))",
	},
	buildCache: {
		label: "Build Cache",
		color: "hsl(var(--chart-4))",
	},
} satisfies ChartConfig;

const formatSize = (bytes: number): string => {
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
	if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
	if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${bytes} B`;
};

export const DockerDiskUsageChart = ({ className }: { className?: string }) => {
	const { data, isLoading, refetch, isRefetching } =
		api.settings.getDockerDiskUsage.useQuery(undefined, {
			refetchOnWindowFocus: false,
		});

	const { chartData, totalBytes } = useMemo(() => {
		const items =
			data
				?.filter((item) => item.sizeBytes > 0)
				.map((item) => {
					const key = TYPE_TO_KEY[item.type] ?? item.type;
					return {
						name: key,
						value: item.sizeBytes,
						size: item.size,
						active: item.active,
						totalCount: item.totalCount,
						reclaimable: item.reclaimable,
						fill: `var(--color-${key})`,
					};
				}) ?? [];
		return {
			chartData: items,
			totalBytes: items.reduce((sum, item) => sum + item.value, 0),
		};
	}, [data]);

	if (isLoading) {
		return <ChartSkeleton />;
	}

	const total = formatSize(totalBytes).split(" ");

	return (
		<ChartFrame
			title="Docker disk usage"
			description="Images, containers, volumes and build cache"
			reading={
				chartData.length > 0 ? (
					<Reading value={total[0]} unit={total[1]} />
				) : undefined
			}
			action={
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Refresh Docker disk usage"
					onClick={() => refetch()}
					disabled={isRefetching}
				>
					<RefreshCw
						className={`size-3.5 ${isRefetching ? "animate-spin" : ""}`}
					/>
				</Button>
			}
			className={className}
		>
			{chartData.length === 0 ? (
				<p className="text-[13px] text-muted-foreground">
					No Docker disk usage data available.
				</p>
			) : (
				<ChartContainer
					config={chartConfig}
					className={`${PLOT_CLASS} [&_.recharts-pie-label-text]:fill-foreground`}
				>
					<PieChart>
						<ChartTooltip
							content={
								<ChartTooltipContent
									nameKey="name"
									formatter={(value, name) => {
										const item = chartData.find((d) => d.name === name);
										if (!item) return [formatSize(value as number), name];
										return [
											`${item.size} — ${item.active} active / ${item.totalCount} total — Reclaimable: ${item.reclaimable}`,
											chartConfig[name as keyof typeof chartConfig]?.label ??
												name,
										];
									}}
								/>
							}
						/>
						<Pie
							data={chartData}
							dataKey="value"
							nameKey="name"
							innerRadius="62%"
							outerRadius="88%"
							strokeWidth={3}
							stroke="hsl(var(--background))"
							minAngle={15}
						>
							{chartData.map((entry) => (
								<Cell key={entry.name} fill={entry.fill} />
							))}
							<Label
								content={({ viewBox }) => {
									if (viewBox && "cx" in viewBox && "cy" in viewBox) {
										return (
											<text
												x={viewBox.cx}
												y={viewBox.cy}
												textAnchor="middle"
												dominantBaseline="middle"
											>
												<tspan
													x={viewBox.cx}
													y={(viewBox.cy || 0) - 8}
													className="fill-foreground text-base font-semibold"
												>
													{formatSize(totalBytes)}
												</tspan>
												<tspan
													x={viewBox.cx}
													y={(viewBox.cy || 0) + 14}
													className="fill-muted-foreground text-xs"
												>
													In use
												</tspan>
											</text>
										);
									}
								}}
							/>
						</Pie>
						<ChartLegend content={<ChartLegendContent nameKey="name" />} />
					</PieChart>
				</ChartContainer>
			)}
		</ChartFrame>
	);
};
