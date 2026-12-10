import { format, parseISO } from "date-fns";
import {
	ChartColumn,
	FolderGit2,
	Layers,
	Loader2,
	XCircle,
} from "lucide-react";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { EmptyState } from "~/components/shared/layout";
import { PageHeader } from "~/components/shared/page-header";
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
import { ChartFrame, Stat, StatStrip } from "./observe-ui";

type RangeDays = 7 | 30 | 90;

const chartConfig = {
	done: { label: "Succeeded", color: "hsl(var(--chart-1))" },
	error: { label: "Failed", color: "hsl(var(--chart-5))" },
	cancelled: { label: "Cancelled", color: "hsl(var(--chart-3))" },
	running: { label: "Running", color: "hsl(var(--chart-2))" },
} satisfies ChartConfig;

export const ShowAnalytics = () => {
	const [rangeDays, setRangeDays] = useState<RangeDays>(30);
	const { data, isLoading, error } = api.overview.analytics.useQuery({
		rangeDays,
	});

	const rangePicker = (
		<Select
			value={String(rangeDays)}
			onValueChange={(value) => setRangeDays(Number(value) as RangeDays)}
		>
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

	const header = (
		<PageHeader
			title="Analytics"
			description="Deployment trends and service composition across your projects."
			actions={rangePicker}
		/>
	);

	if (error) {
		return (
			<>
				{header}
				<EmptyState
					icon={XCircle}
					title="Couldn't load analytics"
					description={error.message}
				/>
			</>
		);
	}

	const hasDeployments = (data?.totals.deployments ?? 0) > 0;
	const byType = Object.entries(data?.serviceInventory.byType ?? {}).sort(
		(a, b) => b[1] - a[1],
	);
	const topProjects = data?.topProjects ?? [];
	const maxProjectDeployments = topProjects[0]?.deployments ?? 0;

	return (
		<>
			{header}
			<StatStrip>
				<Stat
					label="Deployments"
					value={data?.totals.deployments ?? 0}
					caption={`Last ${rangeDays} days`}
				/>
				<Stat
					label="Success rate"
					value={
						data?.totals.successRate === null ||
						data?.totals.successRate === undefined
							? "—"
							: `${data.totals.successRate}%`
					}
					caption={
						data?.totals.successRate === null
							? "No deployments in range"
							: undefined
					}
				/>
				<Stat
					label="Busiest day"
					value={
						data?.totals.busiestDay
							? format(parseISO(data.totals.busiestDay), "MMM d")
							: "—"
					}
					caption={
						data?.totals.busiestDayCount
							? `${data.totals.busiestDayCount} ${data.totals.busiestDayCount === 1 ? "deployment" : "deployments"}`
							: "No deployments in range"
					}
				/>
				<Stat
					label="Services"
					value={data?.serviceInventory.total ?? 0}
					caption={`${data?.serviceInventory.byState.running ?? 0} running · ${data?.serviceInventory.byState.errored ?? 0} errored`}
				/>
			</StatStrip>

			<ChartFrame
				title="Deployments over time"
				description="Daily deployment counts by outcome. Days with no deployments show as zero."
			>
				{isLoading ? (
					<div className="flex h-64 items-center justify-center">
						<Loader2 className="size-5 animate-spin text-muted-foreground" />
					</div>
				) : !hasDeployments ? (
					<EmptyState
						icon={ChartColumn}
						title="No deployments in this range yet"
						className="border-0 p-0"
					/>
				) : (
					<ChartContainer config={chartConfig} className="h-64 w-full">
						<BarChart
							data={data?.deploymentsOverTime ?? []}
							margin={{ top: 10, right: 10, left: 0, bottom: 0 }}
						>
							<CartesianGrid vertical={false} />
							<XAxis
								dataKey="day"
								tickLine={false}
								axisLine={false}
								tickMargin={8}
								minTickGap={24}
								tickFormatter={(value: string) =>
									format(parseISO(value), "MMM d")
								}
							/>
							<YAxis
								tickLine={false}
								axisLine={false}
								allowDecimals={false}
								width={32}
							/>
							<ChartTooltip content={<ChartTooltipContent />} />
							<ChartLegend content={<ChartLegendContent />} />
							<Bar dataKey="done" stackId="a" fill="var(--color-done)" />
							<Bar dataKey="error" stackId="a" fill="var(--color-error)" />
							<Bar
								dataKey="cancelled"
								stackId="a"
								fill="var(--color-cancelled)"
							/>
							<Bar
								dataKey="running"
								stackId="a"
								fill="var(--color-running)"
								radius={[4, 4, 0, 0]}
							/>
						</BarChart>
					</ChartContainer>
				)}
			</ChartFrame>

			<div className="grid gap-4 lg:grid-cols-2">
				<ChartFrame
					title="Service inventory"
					description="What this organization runs, by service type."
				>
					{byType.length === 0 ? (
						<EmptyState
							icon={Layers}
							title="No services yet"
							className="border-0 p-0"
						/>
					) : (
						<ul className="flex flex-col gap-3">
							{byType.map(([type, count]) => (
								<li key={type} className="flex flex-col gap-1.5">
									<div className="flex items-center justify-between gap-3 text-sm">
										<span className="truncate font-medium capitalize">
											{type}
										</span>
										<span className="text-muted-foreground tabular-nums">
											{count}
										</span>
									</div>
									<Progress
										value={
											data?.serviceInventory.total
												? (count / data.serviceInventory.total) * 100
												: 0
										}
										className="h-1.5"
									/>
								</li>
							))}
						</ul>
					)}
				</ChartFrame>

				<ChartFrame
					title="Most active projects"
					description="Ranked by deployments in the selected range."
				>
					{topProjects.length === 0 ? (
						<EmptyState
							icon={FolderGit2}
							title="No deployments in this range yet"
							className="border-0 p-0"
						/>
					) : (
						<ul className="flex flex-col gap-3">
							{topProjects.map((project) => (
								<li key={project.projectId} className="flex flex-col gap-1.5">
									<div className="flex items-center justify-between gap-3 text-sm">
										<span className="truncate font-medium">
											{project.projectName}
										</span>
										<span className="text-muted-foreground tabular-nums">
											{project.deployments}
										</span>
									</div>
									<Progress
										value={
											maxProjectDeployments
												? (project.deployments / maxProjectDeployments) * 100
												: 0
										}
										className="h-1.5"
									/>
								</li>
							))}
						</ul>
					)}
				</ChartFrame>
			</div>
		</>
	);
};
