import { Link } from "@tanstack/react-router";
import { Activity, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
	ChartFrame,
	ChartSkeleton,
	PLOT_CLASS,
	Reading,
	SeriesLegend,
	Stat,
	StatStrip,
	StatStripSkeleton,
} from "~/components/dashboard/analytics/observe-ui";
import { Bento, EmptyState, SectionHeader } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import {
	type ChartConfig,
	ChartContainer,
	ChartTooltip,
	ChartTooltipContent,
} from "~/components/ui/chart";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { formatChartTick } from "~/lib/utils";
import { api } from "~/utils/api";

const RANGES = {
	"1h": "Last hour",
	"12h": "Last 12 hours",
	"24h": "Last 24 hours",
	"7d": "Last 7 days",
	"30d": "Last 30 days",
} as const;
type Range = keyof typeof RANGES;

const REFRESH_MS = 60_000;

const bytes = (value: number) => {
	if (!Number.isFinite(value) || value <= 0) return "0 B";
	const units = ["B", "kB", "MB", "GB", "TB"];
	const step = Math.min(Math.floor(Math.log10(value) / 3), units.length - 1);
	return `${+(value / 1000 ** step).toFixed(step > 2 ? 1 : 0)} ${units[step]}`;
};
const rate = (value: number) => `${bytes(value)}/s`;
const percent = (value: number) => `${+value.toFixed(1)}%`;

const uptime = (seconds: number) => {
	const days = Math.floor(seconds / 86_400);
	const hours = Math.floor((seconds % 86_400) / 3600);
	return days ? `${days}d ${hours}h` : `${hours}h`;
};

type Series = { key: string; label: string; color: string };

const RangeSelect = ({
	value,
	onChange,
}: {
	value: Range;
	onChange: (range: Range) => void;
}) => (
	<Select value={value} onValueChange={(next: Range) => onChange(next)}>
		<SelectTrigger className="w-40" aria-label="Time range">
			<SelectValue />
		</SelectTrigger>
		<SelectContent>
			{Object.entries(RANGES).map(([range, label]) => (
				<SelectItem key={range} value={range}>
					{label}
				</SelectItem>
			))}
		</SelectContent>
	</Select>
);

const HistoryChart = ({
	title,
	points,
	series,
	format,
	max,
}: {
	title: string;
	points: ({ timestamp: number } & Record<string, unknown>)[];
	series: Series[];
	format: (value: number) => string;
	max?: number;
}) => {
	const latest = points.at(-1);
	const domain: [number, number] = [
		points[0]?.timestamp ?? 0,
		latest?.timestamp ?? 0,
	];
	const config = Object.fromEntries(
		series.map(({ key, label, color }) => [key, { label, color }]),
	) satisfies ChartConfig;
	const read = (key: string) => format(Number(latest?.[key] ?? 0));
	const only = series.length === 1 ? series[0] : undefined;

	return (
		<ChartFrame
			title={title}
			reading={only ? <Reading value={read(only.key)} /> : undefined}
			description={
				only ? undefined : (
					<SeriesLegend
						items={series.map(({ key, label, color }) => ({
							label,
							color,
							value: read(key),
						}))}
					/>
				)
			}
		>
			<ChartContainer config={config} className={PLOT_CLASS}>
				<AreaChart data={points}>
					<CartesianGrid vertical={false} />
					<XAxis
						dataKey="timestamp"
						type="number"
						scale="time"
						domain={["dataMin", "dataMax"]}
						tickLine={false}
						axisLine={false}
						tickMargin={8}
						minTickGap={40}
						tickFormatter={(value) => formatChartTick(value, domain)}
					/>
					<YAxis
						width={64}
						tickLine={false}
						axisLine={false}
						domain={[0, max ?? "auto"]}
						tickFormatter={format}
					/>
					<ChartTooltip
						cursor={false}
						content={
							<ChartTooltipContent
								labelFormatter={(_, payload) =>
									new Date(
										payload?.[0]?.payload?.timestamp ?? 0,
									).toLocaleString()
								}
								formatter={(value, name) => (
									<span className="flex w-full justify-between gap-4 tabular-nums">
										<span className="text-muted-foreground">
											{config[name as string]?.label ?? name}
										</span>
										<span>{format(Number(value))}</span>
									</span>
								)}
							/>
						}
					/>
					{series.map(({ key, color }) => (
						<Area
							key={key}
							dataKey={key}
							type="monotone"
							isAnimationActive={false}
							stroke={color}
							fill={color}
							fillOpacity={0.15}
							strokeWidth={2}
						/>
					))}
				</AreaChart>
			</ChartContainer>
		</ChartFrame>
	);
};

const HistorySkeleton = () => (
	<Bento>
		<StatStripSkeleton />
		<ChartSkeleton />
		<ChartSkeleton />
		<ChartSkeleton />
		<ChartSkeleton />
	</Bento>
);

const TurnedOff = ({ serverId }: { serverId?: string | null }) => (
	<EmptyState
		icon={Activity}
		title="No history is kept yet"
		description={
			serverId
				? "Turn on monitoring in this server's setup to keep CPU, memory, disk and network readings over time."
				: "Turn on monitoring to keep CPU, memory, disk and network readings over time."
		}
		action={
			serverId ? (
				<Button variant="outline" size="sm" asChild>
					<Link to="/dashboard/settings/servers">Open servers</Link>
				</Button>
			) : undefined
		}
	/>
);

const NoReadings = ({ serverId }: { serverId?: string | null }) => {
	const { data: error } = api.server.getAgentSendError.useQuery({
		serverId: serverId ?? undefined,
	});
	return (
		<EmptyState
			icon={error ? TriangleAlert : Activity}
			title={error ? "The agent can't report" : "Waiting for the first reading"}
			description={
				error ? (
					<span className="break-words text-destructive">{error}</span>
				) : (
					"The agent reports every minute. The first chart appears after a few readings."
				)
			}
		/>
	);
};

/** Readings the monitoring agent stored for a server, or for Dokploy's own. */
export const AgentHostMonitoring = ({
	serverId,
}: {
	serverId?: string | null;
}) => {
	const [range, setRange] = useState<Range>("1h");
	const { data, isPending, error } = api.server.getAgentMetrics.useQuery(
		{ serverId: serverId ?? undefined, range },
		{ refetchInterval: REFRESH_MS },
	);

	if (isPending) return <HistorySkeleton />;
	if (error) {
		return (
			<EmptyState
				icon={TriangleAlert}
				title="Couldn't load the history"
				description={error.message}
			/>
		);
	}
	if (!data.enabled) return <TurnedOff serverId={serverId} />;
	const latest = data.points.at(-1);
	if (!latest) return <NoReadings serverId={serverId} />;

	return (
		<div className="flex w-full flex-col gap-4">
			<SectionHeader
				title="Server history"
				description={
					data.info
						? `${data.info.os} · kernel ${data.info.kernel} · ${data.info.arch}`
						: undefined
				}
				actions={<RangeSelect value={range} onChange={setRange} />}
			/>
			<Bento>
				<StatStrip>
					<Stat label="Uptime" value={uptime(latest.uptime)} />
					<Stat
						label="CPU"
						value={percent(latest.cpu)}
						caption={
							data.info
								? `${data.info.cpuCores} cores · ${data.info.cpuModel}`
								: undefined
						}
					/>
					<Stat
						label="Memory"
						value={bytes(latest.memUsed)}
						caption={`of ${bytes(latest.memTotal)}`}
					/>
					<Stat
						label="Disk"
						value={bytes(latest.diskUsed)}
						caption={`of ${bytes(latest.diskTotal)}`}
					/>
				</StatStrip>
				<HistoryChart
					title="CPU"
					points={data.points}
					format={percent}
					max={100}
					series={[{ key: "cpu", label: "CPU", color: "var(--chart-1)" }]}
				/>
				<HistoryChart
					title="Memory"
					points={data.points}
					format={bytes}
					max={latest.memTotal || undefined}
					series={[
						{ key: "memUsed", label: "Memory", color: "var(--chart-2)" },
					]}
				/>
				<HistoryChart
					title="Network"
					points={data.points}
					format={rate}
					series={[
						{ key: "netRx", label: "In", color: "var(--chart-3)" },
						{ key: "netTx", label: "Out", color: "var(--chart-4)" },
					]}
				/>
				<HistoryChart
					title="Disk activity"
					points={data.points}
					format={rate}
					series={[
						{ key: "diskRead", label: "Read", color: "var(--chart-3)" },
						{ key: "diskWrite", label: "Write", color: "var(--chart-4)" },
					]}
				/>
			</Bento>
		</div>
	);
};

/** The same readings for one service, added up over its containers. */
export const AgentServiceMonitoring = ({
	serverId,
	serviceId,
}: {
	serverId?: string | null;
	serviceId: string;
}) => {
	const [range, setRange] = useState<Range>("1h");
	const { data, isPending, error } =
		api.server.getAgentContainerMetrics.useQuery(
			{ serverId: serverId ?? undefined, serviceId, range },
			{ refetchInterval: REFRESH_MS, enabled: !!serviceId },
		);

	const header = (
		<SectionHeader
			title="History"
			description="Usage of this service over time, added up over its containers."
			actions={
				data?.enabled ? (
					<RangeSelect value={range} onChange={setRange} />
				) : undefined
			}
		/>
	);
	const body = () => {
		if (isPending) return <HistorySkeleton />;
		if (error) {
			return (
				<EmptyState
					icon={TriangleAlert}
					title="Couldn't load the history"
					description={error.message}
				/>
			);
		}
		if (!data.enabled) return <TurnedOff serverId={serverId} />;
		if (!data.points.length) return <NoReadings serverId={serverId} />;
		return (
			<Bento>
				<HistoryChart
					title="CPU"
					points={data.points}
					format={percent}
					series={[{ key: "cpu", label: "CPU", color: "var(--chart-1)" }]}
				/>
				<HistoryChart
					title="Memory"
					points={data.points}
					format={bytes}
					series={[
						{ key: "memUsed", label: "Memory", color: "var(--chart-2)" },
					]}
				/>
				<HistoryChart
					title="Network"
					points={data.points}
					format={rate}
					series={[
						{ key: "netRx", label: "In", color: "var(--chart-3)" },
						{ key: "netTx", label: "Out", color: "var(--chart-4)" },
					]}
				/>
				<HistoryChart
					title="Disk activity"
					points={data.points}
					format={rate}
					series={[
						{ key: "diskRead", label: "Read", color: "var(--chart-3)" },
						{ key: "diskWrite", label: "Write", color: "var(--chart-4)" },
					]}
				/>
			</Bento>
		);
	};

	return (
		<div className="flex w-full flex-col gap-4">
			{header}
			{body()}
		</div>
	);
};
