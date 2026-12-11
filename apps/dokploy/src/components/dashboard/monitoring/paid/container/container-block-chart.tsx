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

interface ContainerMetric {
	timestamp: string;
	BlockIO: {
		read: number;
		write: number;
		readUnit: string;
		writeUnit: string;
	};
}

interface Props {
	data: ContainerMetric[];
}

const chartConfig = {
	read: {
		label: "Read",
		color: "hsl(var(--chart-1))",
	},
	write: {
		label: "Write",
		color: "hsl(var(--chart-2))",
	},
} satisfies ChartConfig;

export const ContainerBlockChart = ({ data }: Props) => {
	const formattedData = data.map((metric) => ({
		timestamp: metric.timestamp,
		read: metric.BlockIO.read,
		write: metric.BlockIO.write,
		readUnit: metric.BlockIO.readUnit,
		writeUnit: metric.BlockIO.writeUnit,
	}));

	const latestData = formattedData[formattedData.length - 1] || {
		timestamp: "",
		read: 0,
		write: 0,
		readUnit: "B",
		writeUnit: "B",
	};

	return (
		<ChartFrame
			title="Block I/O"
			description={
				<SeriesLegend
					items={[
						{
							label: "Read",
							value: `${latestData.read} ${latestData.readUnit}`,
							color: "hsl(var(--chart-1))",
						},
						{
							label: "Write",
							value: `${latestData.write} ${latestData.writeUnit}`,
							color: "hsl(var(--chart-2))",
						},
					]}
				/>
			}
		>
			<ChartContainer config={chartConfig} className={PLOT_CLASS}>
				<AreaChart data={formattedData}>
					<defs>
						<linearGradient id="fillRead" x1="0" y1="0" x2="0" y2="1">
							<stop
								offset="5%"
								stopColor="hsl(var(--chart-1))"
								stopOpacity={0.3}
							/>
							<stop
								offset="95%"
								stopColor="hsl(var(--chart-1))"
								stopOpacity={0.1}
							/>
						</linearGradient>
						<linearGradient id="fillWrite" x1="0" y1="0" x2="0" y2="1">
							<stop
								offset="5%"
								stopColor="hsl(var(--chart-2))"
								stopOpacity={0.3}
							/>
							<stop
								offset="95%"
								stopColor="hsl(var(--chart-2))"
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
					<YAxis />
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
													Read
												</span>
												<span className="font-bold">
													{data.read}
													{data.readUnit}
												</span>
											</div>
											<div className="flex flex-col">
												<span className="text-[0.70rem] uppercase text-muted-foreground">
													Write
												</span>
												<span className="font-bold">
													{data.write}
													{data.writeUnit}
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
						name="Write"
						dataKey="write"
						type="monotone"
						isAnimationActive={false}
						fill="url(#fillWrite)"
						stroke="hsl(var(--chart-2))"
						strokeWidth={2}
						fillOpacity={0.3}
					/>
					<Area
						name="Read"
						dataKey="read"
						type="monotone"
						isAnimationActive={false}
						fill="url(#fillRead)"
						stroke="hsl(var(--chart-1))"
						strokeWidth={2}
						fillOpacity={0.3}
					/>
				</AreaChart>
			</ChartContainer>
		</ChartFrame>
	);
};
