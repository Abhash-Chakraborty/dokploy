import { format, parseISO } from "date-fns";
import { ChartColumn, Clock, FolderGit2, Timer } from "lucide-react";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { formatSeconds } from "~/components/abhash/ci/ci-ui";
import {
	ChartFrame,
	ChartSkeleton,
	PLOT_CLASS,
	Reading,
	Stat,
	StatStrip,
	StatStripSkeleton,
} from "~/components/dashboard/analytics/observe-ui";
import { Bento, EmptyState } from "~/components/shared/layout";
import {
	type ChartConfig,
	ChartContainer,
	ChartLegend,
	ChartLegendContent,
	ChartTooltip,
	ChartTooltipContent,
} from "~/components/ui/chart";
import { Progress } from "~/components/ui/progress";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api } from "~/utils/api";

const trendConfig = {
	passed: { label: "Passed", color: "hsl(var(--chart-1))" },
	failed: { label: "Failed", color: "hsl(var(--chart-5))" },
} satisfies ChartConfig;

const timingConfig = {
	p50: { label: "p50", color: "hsl(var(--chart-2))" },
	p90: { label: "p90", color: "hsl(var(--chart-4))" },
} satisfies ChartConfig;

const money = (value: number) =>
	value >= 100 ? `$${Math.round(value)}` : `$${value.toFixed(2)}`;

export const CiInsights = () => {
	const [days, setDays] = useState(30);
	const { data, isPending } = api.ciRuns.insights.useQuery({ days });

	const range = (
		<Select value={String(days)} onValueChange={(v) => setDays(Number(v))}>
			<SelectTrigger className="w-40" aria-label="Date range">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="7">Last 7 days</SelectItem>
				<SelectItem value="30">Last 30 days</SelectItem>
				<SelectItem value="90">Last 90 days</SelectItem>
			</SelectContent>
		</Select>
	);

	if (isPending || !data)
		return (
			<div className="flex flex-col gap-4">
				<div className="flex justify-end">{range}</div>
				<StatStripSkeleton />
				<Bento>
					<ChartSkeleton span={8} />
					<ChartSkeleton span={4} />
					<ChartSkeleton span={6} />
					<ChartSkeleton span={6} />
				</Bento>
			</div>
		);

	const finished = data.trend.reduce((s, d) => s + d.passed + d.failed, 0);
	const passed = data.trend.reduce((s, d) => s + d.passed, 0);
	const passRate = finished > 0 ? Math.round((passed / finished) * 100) : null;
	const maxMinutes = data.repos[0]?.minutes ?? 0;
	const maxQueue = Math.max(0, ...data.queues.map((q) => q.p90 ?? 0));
	const empty = data.runs === 0;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex justify-end">{range}</div>
			<StatStrip>
				<Stat label="Jobs" value={data.runs} caption={`Last ${days} days`} />
				<Stat
					label="Pass rate"
					value={passRate === null ? "—" : `${passRate}%`}
					caption={
						data.flaky > 0
							? `${data.flaky} flaky ${data.flaky === 1 ? "pass" : "passes"}`
							: "No flaky passes"
					}
				/>
				<Stat
					label="Minutes run"
					value={data.totalMinutes.toLocaleString()}
					caption={`${data.selfHostedMinutes.toLocaleString()} on your own runners`}
				/>
				<Stat
					label="On GitHub-hosted runners"
					value={`about ${money(data.githubCostEstimate)}`}
					caption="Estimate at $0.006 a minute, Linux 2-core"
				/>
			</StatStrip>
			{empty ? (
				<EmptyState
					icon={ChartColumn}
					title="No finished jobs in this range"
					description="Pass rates, timings and minutes show up here once GitHub reports finished jobs for your connected repositories."
				/>
			) : (
				<Bento>
					<ChartFrame
						span={8}
						title="Pass rate"
						description="Finished jobs per day by outcome. Cancelled and skipped jobs are left out."
						reading={
							<Reading value={passRate === null ? "—" : passRate} unit="%" />
						}
					>
						<ChartContainer config={trendConfig} className={PLOT_CLASS}>
							<BarChart
								data={data.trend}
								margin={{ top: 10, right: 10, left: 0, bottom: 0 }}
							>
								<CartesianGrid vertical={false} />
								<XAxis
									dataKey="day"
									tickLine={false}
									axisLine={false}
									tickMargin={8}
									minTickGap={24}
									tickFormatter={(v: string) => format(parseISO(v), "MMM d")}
								/>
								<YAxis
									tickLine={false}
									axisLine={false}
									allowDecimals={false}
									width={32}
								/>
								<ChartTooltip content={<ChartTooltipContent />} />
								<ChartLegend content={<ChartLegendContent />} />
								<Bar dataKey="passed" stackId="a" fill="var(--color-passed)" />
								<Bar
									dataKey="failed"
									stackId="a"
									fill="var(--color-failed)"
									radius={[4, 4, 0, 0]}
								/>
							</BarChart>
						</ChartContainer>
					</ChartFrame>
					<ChartFrame
						span={4}
						title="Minutes per repository"
						description="Each job rounded up to the minute, as GitHub bills it."
					>
						{data.repos.length === 0 ? (
							<EmptyState
								icon={FolderGit2}
								title="No minutes yet"
								className="border-0 p-0"
							/>
						) : (
							<ul className="flex flex-col gap-3">
								{data.repos.slice(0, 6).map((r) => (
									<li key={r.repo} className="flex flex-col gap-1.5">
										<div className="flex items-center justify-between gap-3 text-sm">
											<span className="truncate font-medium">{r.repo}</span>
											<span className="text-muted-foreground tabular-nums">
												{r.minutes.toLocaleString()} min
											</span>
										</div>
										<Progress
											value={maxMinutes ? (r.minutes / maxMinutes) * 100 : 0}
											className="h-1.5"
										/>
									</li>
								))}
							</ul>
						)}
					</ChartFrame>
					<ChartFrame
						span={7}
						title="Time per workflow"
						description="How long jobs take: half finish within p50, nine in ten within p90."
					>
						<ChartContainer
							config={timingConfig}
							className="aspect-auto w-full"
							style={{ height: Math.max(150, data.workflows.length * 34 + 40) }}
						>
							<BarChart
								data={data.workflows.map((w) => ({
									name: w.name,
									p50: Math.round((w.p50 ?? 0) / 6) / 10,
									p90: Math.round((w.p90 ?? 0) / 6) / 10,
								}))}
								layout="vertical"
								margin={{ top: 0, right: 10, left: 0, bottom: 0 }}
							>
								<CartesianGrid horizontal={false} />
								<XAxis
									type="number"
									tickLine={false}
									axisLine={false}
									unit=" min"
								/>
								<YAxis
									type="category"
									dataKey="name"
									tickLine={false}
									axisLine={false}
									width={170}
									tickFormatter={(v: string) =>
										v.length > 26 ? `${v.slice(0, 25)}…` : v
									}
								/>
								<ChartTooltip content={<ChartTooltipContent />} />
								<ChartLegend content={<ChartLegendContent />} />
								<Bar
									dataKey="p50"
									fill="var(--color-p50)"
									radius={[0, 3, 3, 0]}
								/>
								<Bar
									dataKey="p90"
									fill="var(--color-p90)"
									radius={[0, 3, 3, 0]}
								/>
							</BarChart>
						</ChartContainer>
					</ChartFrame>
					<ChartFrame
						span={5}
						title="Queue time by runner"
						description="Wait from queued to a runner starting the job."
					>
						{data.queues.length === 0 ? (
							<EmptyState
								icon={Clock}
								title="No queue data yet"
								className="border-0 p-0"
							/>
						) : (
							<ul className="flex flex-col gap-3">
								{data.queues.map((q) => (
									<li key={q.name} className="flex flex-col gap-1.5">
										<div className="flex items-center justify-between gap-3 text-sm">
											<span className="flex min-w-0 items-center gap-2">
												<Timer className="size-4 shrink-0 text-muted-foreground" />
												<span className="truncate font-medium">{q.name}</span>
											</span>
											<span className="shrink-0 text-muted-foreground tabular-nums">
												p50 {formatSeconds(q.p50)} · p90 {formatSeconds(q.p90)}
											</span>
										</div>
										<Progress
											value={maxQueue ? ((q.p90 ?? 0) / maxQueue) * 100 : 0}
											className="h-1.5"
										/>
									</li>
								))}
							</ul>
						)}
					</ChartFrame>
					<ChartFrame
						span={12}
						title="Workflows"
						description="Pass rate and timings for the busiest workflows in this range."
					>
						<ul className="grid gap-x-8 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
							{data.workflows.map((w) => (
								<li
									key={w.name}
									className="flex min-w-0 items-center justify-between gap-3 border-b border-border/50 py-2 text-sm"
								>
									<span className="truncate">{w.name}</span>
									<span className="shrink-0 text-muted-foreground tabular-nums">
										<span
											className={
												w.passRate < 80 ? "text-status-failed" : undefined
											}
										>
											{w.passRate}%
										</span>{" "}
										· {w.runs} {w.runs === 1 ? "job" : "jobs"} ·{" "}
										{formatSeconds(w.p50)}
									</span>
								</li>
							))}
						</ul>
					</ChartFrame>
				</Bento>
			)}
		</div>
	);
};
