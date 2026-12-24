import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
	type ChartConfig,
	ChartContainer,
	ChartTooltip,
	ChartTooltipContent,
} from "~/components/ui/chart";

export interface RequestDistributionChartProps {
	data: { hour: string; count: number }[];
}

const chartConfig = {
	views: {
		label: "Page Views",
	},
	count: {
		label: "Count",
		color: "var(--chart-1)",
	},
} satisfies ChartConfig;

export const RequestDistributionChart = ({
	data,
}: RequestDistributionChartProps) => {
	return (
		<ChartContainer
			config={chartConfig}
			className="aspect-auto h-[200px] w-full"
		>
			<AreaChart
				accessibilityLayer
				data={data}
				margin={{
					top: 10,
					left: 12,
					right: 12,
					bottom: 0,
				}}
			>
				<CartesianGrid vertical={false} />
				<XAxis
					dataKey="hour"
					tickLine={false}
					axisLine={false}
					tickMargin={8}
					tickFormatter={(value) =>
						new Date(value).toLocaleTimeString([], {
							hour: "2-digit",
							minute: "2-digit",
						})
					}
				/>
				<YAxis
					tickLine={false}
					axisLine={false}
					tickMargin={8}
					allowDataOverflow={false}
					domain={[0, "auto"]}
				/>
				<ChartTooltip
					cursor={false}
					content={<ChartTooltipContent indicator="line" />}
					labelFormatter={(value) =>
						typeof value === "string" || typeof value === "number"
							? new Date(value).toLocaleString([], {
									month: "short",
									day: "numeric",
									hour: "2-digit",
									minute: "2-digit",
								})
							: value
					}
				/>
				<Area
					dataKey="count"
					type="monotone"
					isAnimationActive={false}
					fill="var(--chart-1)"
					fillOpacity={0.4}
					stroke="var(--chart-1)"
				/>
			</AreaChart>
		</ChartContainer>
	);
};
