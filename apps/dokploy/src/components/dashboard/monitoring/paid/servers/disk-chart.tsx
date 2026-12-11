import {
	Label,
	PolarGrid,
	PolarRadiusAxis,
	RadialBar,
	RadialBarChart,
} from "recharts";

import {
	ChartFrame,
	PLOT_CLASS,
	Reading,
} from "~/components/dashboard/analytics/observe-ui";
import { type ChartConfig, ChartContainer } from "~/components/ui/chart";

interface RadialChartProps {
	data: any;
}

export function DiskChart({ data }: RadialChartProps) {
	const diskUsed = Number.parseFloat(data.diskUsed || 0);
	const totalDiskGB = Number.parseFloat(data.totalDisk || 0);
	const usedDiskGB = (totalDiskGB * diskUsed) / 100;

	const chartData = [
		{
			disk: 25,
			fill: "hsl(var(--chart-2))",
		},
	];

	const chartConfig = {
		disk: {
			label: "Disk",
			color: "hsl(var(--chart-2))",
		},
	} satisfies ChartConfig;

	const endAngle = (diskUsed * 360) / 100;

	return (
		<ChartFrame
			title="Disk"
			description={`${usedDiskGB.toFixed(1)} GB of ${totalDiskGB.toFixed(1)} GB`}
			reading={<Reading value={diskUsed.toFixed(1)} unit="%" />}
		>
			<ChartContainer config={chartConfig} className={PLOT_CLASS}>
				<RadialBarChart
					data={chartData}
					startAngle={0}
					endAngle={endAngle}
					innerRadius={62}
					outerRadius={86}
				>
					<PolarGrid
						gridType="circle"
						radialLines={false}
						stroke="none"
						className="first:fill-muted last:fill-background"
						polarRadius={[67, 58]}
					/>
					<RadialBar
						dataKey="disk"
						background
						cornerRadius={10}
						fill="hsl(var(--chart-2))"
					/>
					<PolarRadiusAxis tick={false} tickLine={false} axisLine={false}>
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
												y={viewBox.cy}
												className="fill-foreground text-2xl font-semibold"
											>
												{diskUsed.toFixed(1)}%
											</tspan>
											<tspan
												x={viewBox.cx}
												y={(viewBox.cy || 0) + 24}
												className="fill-muted-foreground text-sm"
											>
												Used
											</tspan>
										</text>
									);
								}
							}}
						/>
					</PolarRadiusAxis>
				</RadialBarChart>
			</ChartContainer>
		</ChartFrame>
	);
}
