import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
	ChartFrame,
	PLOT_CLASS,
	SeriesLegend,
} from "~/components/dashboard/analytics/observe-ui";
import {
	type ChartConfig,
	ChartContainer,
	ChartTooltip,
} from "~/components/ui/chart";
import { formatTimestamp } from "~/lib/utils";

interface NetworkChartProps {
	data: any[];
}

function formatNetworkGB(valueInMB: number) {
	if (Number.isNaN(valueInMB)) return "0";
	return (valueInMB / 1024).toFixed(1);
}

const chartConfig = {
	networkIn: {
		label: "Network In",
		color: "hsl(var(--chart-3))",
	},
	networkOut: {
		label: "Network Out",
		color: "hsl(var(--chart-4))",
	},
} satisfies ChartConfig;

export function NetworkChart({ data }: NetworkChartProps) {
	const latestData = data[data.length - 1] || {};

	return (
		<ChartFrame
			title="Network"
			reading={
				<span className="text-[13px] text-muted-foreground">Since boot</span>
			}
			description={
				<SeriesLegend
					items={[
						{
							label: "In",
							value: `${formatNetworkGB(latestData.networkIn)} GB`,
							color: "hsl(var(--chart-3))",
						},
						{
							label: "Out",
							value: `${formatNetworkGB(latestData.networkOut)} GB`,
							color: "hsl(var(--chart-4))",
						},
					]}
				/>
			}
		>
			<ChartContainer config={chartConfig} className={PLOT_CLASS}>
				<AreaChart data={data}>
					<defs>
						<linearGradient id="fillNetworkIn" x1="0" y1="0" x2="0" y2="1">
							<stop
								offset="5%"
								stopColor="hsl(var(--chart-3))"
								stopOpacity={0.8}
							/>
							<stop
								offset="95%"
								stopColor="hsl(var(--chart-3))"
								stopOpacity={0.1}
							/>
						</linearGradient>
						<linearGradient id="fillNetworkOut" x1="0" y1="0" x2="0" y2="1">
							<stop
								offset="5%"
								stopColor="hsl(var(--chart-4))"
								stopOpacity={0.8}
							/>
							<stop
								offset="95%"
								stopColor="hsl(var(--chart-4))"
								stopOpacity={0.1}
							/>
						</linearGradient>
					</defs>
					<CartesianGrid vertical={false} />
					<XAxis
						dataKey="timestamp"
						tickLine={false}
						axisLine={false}
						tickMargin={8}
						minTickGap={32}
						tickFormatter={(value) => formatTimestamp(value)}
					/>
					<YAxis tickFormatter={(value) => `${formatNetworkGB(value)} GB`} />
					<ChartTooltip
						cursor={false}
						content={({ active, payload, label }) => {
							if (active && payload && payload.length) {
								const data = payload?.[0]?.payload;
								return (
									<div className="rounded-lg p-2 bg-muted/40">
										<div className="grid grid-cols-2 gap-2">
											<div className="flex flex-col">
												<span className="text-[0.70rem] uppercase text-muted-foreground">
													Time
												</span>
												<span className="font-bold">
													{formatTimestamp(label)}
												</span>
											</div>
											<div className="flex flex-col">
												<span className="text-[0.70rem] uppercase text-muted-foreground">
													Network
												</span>
												<span className="font-bold">
													↑ {formatNetworkGB(data.networkOut)} GB
													<br />↓ {formatNetworkGB(data.networkIn)} GB
												</span>
											</div>
										</div>
									</div>
								);
							}
							return null;
						}}
					/>
					<Area
						name="Network In"
						dataKey="networkIn"
						type="monotone"
						isAnimationActive={false}
						fill="url(#fillNetworkIn)"
						stroke="hsl(var(--chart-3))"
						strokeWidth={2}
					/>
					<Area
						name="Network Out"
						dataKey="networkOut"
						type="monotone"
						isAnimationActive={false}
						fill="url(#fillNetworkOut)"
						stroke="hsl(var(--chart-4))"
						strokeWidth={2}
					/>
				</AreaChart>
			</ChartContainer>
		</ChartFrame>
	);
}
