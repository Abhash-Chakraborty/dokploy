import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { Badge } from "~/components/ui/badge";
import {
	type ChartConfig,
	ChartContainer,
	ChartTooltip,
} from "~/components/ui/chart";
import { api } from "~/utils/api";

type Side = {
	requests: number;
	errors: number;
	errorRate: number;
	p95Ms: number | null;
};

export type TimelinePoint = {
	at: string;
	weight: number;
	step: number;
	verdict?: "pass" | "fail" | "low" | "hold";
	reason?: string;
	live?: Side;
	next?: Side;
};

type TimelineEvent = { at: string; message: string };

const chartConfig = {
	weight: { label: "New copy", color: "hsl(var(--chart-1))" },
} satisfies ChartConfig;

const VERDICT: Record<
	NonNullable<TimelinePoint["verdict"]>,
	{ label: string; variant: "green" | "red" | "yellow" | "secondary" }
> = {
	pass: { label: "Passed", variant: "green" },
	fail: { label: "Rolled back", variant: "red" },
	low: { label: "Low traffic", variant: "secondary" },
	hold: { label: "Held", variant: "yellow" },
};

const time = (value: string | number) =>
	new Date(value).toLocaleTimeString([], {
		hour: "2-digit",
		minute: "2-digit",
	});

const rate = (side?: Side) =>
	side && side.requests > 0 ? `${(side.errorRate * 100).toFixed(1)}%` : "-";
const p95 = (side?: Side) =>
	side?.p95Ms != null && side.requests > 0 ? `${side.p95Ms} ms` : "-";

/** The weight held until the next point, so the chart reads as steps. */
const series = (points: TimelinePoint[], until: number | null) => {
	const rows = points.map((p) => ({
		t: new Date(p.at).getTime(),
		weight: p.weight,
	}));
	const last = rows.at(-1);
	if (last && until && until > last.t) {
		rows.push({ t: until, weight: last.weight });
	}
	return rows;
};

export const TrafficSplitChart = ({
	points,
	until,
}: {
	points: TimelinePoint[];
	until: number | null;
}) => {
	const data = series(points, until);
	if (data.length === 0) return null;
	return (
		<ChartContainer
			config={chartConfig}
			className="aspect-auto h-[140px] w-full"
		>
			<AreaChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
				<defs>
					<linearGradient id="fillCanaryWeight" x1="0" y1="0" x2="0" y2="1">
						<stop
							offset="5%"
							stopColor="hsl(var(--chart-1))"
							stopOpacity={0.6}
						/>
						<stop
							offset="95%"
							stopColor="hsl(var(--chart-1))"
							stopOpacity={0.05}
						/>
					</linearGradient>
				</defs>
				<CartesianGrid vertical={false} />
				<XAxis
					dataKey="t"
					type="number"
					scale="time"
					domain={["dataMin", "dataMax"]}
					tickLine={false}
					axisLine={false}
					tickMargin={8}
					minTickGap={40}
					tickFormatter={time}
				/>
				<YAxis
					width={40}
					domain={[0, 100]}
					ticks={[0, 25, 50, 75, 100]}
					tickFormatter={(value) => `${value}%`}
					tickLine={false}
					axisLine={false}
				/>
				<ChartTooltip
					cursor={false}
					content={({ active, payload }) => {
						const row = payload?.[0]?.payload as
							| { t: number; weight: number }
							| undefined;
						if (!active || !row) return null;
						return (
							<div className="rounded-lg border bg-background px-2.5 py-1.5 text-xs shadow-sm">
								<div className="text-muted-foreground tabular-nums">
									{time(row.t)}
								</div>
								<div className="font-medium tabular-nums">
									{row.weight}% new, {100 - row.weight}% live
								</div>
							</div>
						);
					}}
				/>
				<Area
					dataKey="weight"
					type="stepAfter"
					stroke="hsl(var(--chart-1))"
					fill="url(#fillCanaryWeight)"
					strokeWidth={2}
					isAnimationActive={false}
				/>
			</AreaChart>
		</ChartContainer>
	);
};

export const StepDecisions = ({ points }: { points: TimelinePoint[] }) => {
	const judged = points.filter((p) => p.verdict);
	if (judged.length === 0) {
		return (
			<p className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-center text-[13px] text-muted-foreground">
				The first check runs when this step ends. Each check compares the new
				copy's 5xx rate and p95 latency with the live copy's.
			</p>
		);
	}
	return (
		<div className="overflow-x-auto rounded-lg border border-border/60">
			<table className="w-full min-w-[560px] text-[13px]">
				<thead className="bg-muted/40 text-xs text-muted-foreground">
					<tr className="text-left">
						<th className="px-3 py-2 font-medium">Time</th>
						<th className="px-3 py-2 font-medium">Step</th>
						<th className="px-3 py-2 font-medium">Requests new / live</th>
						<th className="px-3 py-2 font-medium">5xx new / live</th>
						<th className="px-3 py-2 font-medium">p95 new / live</th>
						<th className="px-3 py-2 font-medium">Result</th>
					</tr>
				</thead>
				<tbody>
					{judged.map((p) => {
						const verdict = p.verdict ? VERDICT[p.verdict] : null;
						return (
							<tr
								key={`${p.at}-${p.step}`}
								className="border-t border-border/60 align-top"
								title={p.reason}
							>
								<td className="px-3 py-2 tabular-nums text-muted-foreground">
									{time(p.at)}
								</td>
								<td className="px-3 py-2 tabular-nums">{p.weight}%</td>
								<td className="px-3 py-2 tabular-nums">
									{p.next?.requests ?? 0} / {p.live?.requests ?? 0}
								</td>
								<td className="px-3 py-2 tabular-nums">
									{rate(p.next)} / {rate(p.live)}
								</td>
								<td className="px-3 py-2 tabular-nums">
									{p95(p.next)} / {p95(p.live)}
								</td>
								<td className="px-3 py-2">
									{verdict && (
										<Badge variant={verdict.variant}>{verdict.label}</Badge>
									)}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
};

export const EventList = ({ events }: { events: TimelineEvent[] }) => (
	<ul className="flex flex-col gap-1.5">
		{[...events].reverse().map((event) => (
			<li
				key={`${event.at}-${event.message}`}
				className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-3 text-[13px]"
			>
				<span className="text-muted-foreground tabular-nums">
					{new Date(event.at).toLocaleTimeString()}
				</span>
				<span className="min-w-0 break-words">{event.message}</span>
			</li>
		))}
	</ul>
);

const STRATEGY_LABEL: Record<string, string> = {
	rolling: "Rolling",
	blue_green: "Blue-green",
	canary: "Canary",
};

/** The rollout of one deployment, shown in its detail view. Renders nothing for plain deploys. */
export const DeploymentRollout = ({
	deploymentId,
}: {
	deploymentId: string;
}) => {
	const { data } = api.blueGreen.timeline.useQuery(
		{ deploymentId },
		{ enabled: !!deploymentId },
	);
	if (!data) return null;
	const until = new Date(data.updatedAt).getTime();
	const recorded = data.points as TimelinePoint[];
	const last = recorded.at(-1);
	// Points are written when a step is judged; the move to 100% on finish isn't one.
	const points =
		data.phase === "finished" && last && last.weight < 100
			? [
					...recorded,
					{
						...last,
						at: new Date(until).toISOString(),
						weight: 100,
						verdict: undefined,
					},
				]
			: recorded;
	return (
		<section className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card/40 p-4">
			<div className="flex items-center gap-2 text-sm font-medium">
				{STRATEGY_LABEL[data.strategy] ?? "Rollout"} rollout
				<Badge variant="secondary">{data.phase.replace("_", " ")}</Badge>
			</div>
			{points.length > 0 && (
				<div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
					<TrafficSplitChart points={points} until={until} />
					<StepDecisions points={points} />
				</div>
			)}
			{data.events.length > 0 && (
				<div className="max-h-40 overflow-y-auto">
					<EventList events={data.events} />
				</div>
			)}
		</section>
	);
};
