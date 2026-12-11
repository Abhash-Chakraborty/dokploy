import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import { AlertCircle, Calendar as CalendarIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
	ChartFrame,
	Stat,
	StatStrip,
} from "~/components/dashboard/analytics/observe-ui";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState, SPAN, Tile } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { Calendar } from "~/components/ui/calendar";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { useRefreshInterval } from "~/utils/hooks/use-platform-defaults";
import { RequestDistributionChart } from "./request-distribution-chart";
import { RequestsTable } from "./requests-table";

export type LogEntry = NonNullable<
	RouterOutputs["settings"]["readStatsLogs"]["data"]
>[0];

export const ShowRequests = () => {
	const { data: isActive, refetch } =
		api.settings.haveActivateRequests.useQuery();
	const { mutateAsync: toggleRequests } =
		api.settings.toggleRequests.useMutation();

	const { data: logCleanupStatus } =
		api.settings.getLogCleanupStatus.useQuery();
	const { mutateAsync: updateLogCleanup } =
		api.settings.updateLogCleanup.useMutation();
	const [cronExpression, setCronExpression] = useState<string | null>(null);

	// Set default date range to last 3 days
	const getDefaultDateRange = () => {
		const to = new Date();
		const from = new Date();
		from.setDate(from.getDate() - 3);
		return { from, to };
	};

	const [dateRange, setDateRange] = useState<{
		from: Date | undefined;
		to: Date | undefined;
	}>(() => getDefaultDateRange());

	// Check if logs exist to determine if traefik has been reloaded
	// Only fetch when active to minimize network calls
	const { data: statsLogsCheck } = api.settings.readStatsLogs.useQuery(
		{
			page: {
				pageIndex: 0,
				pageSize: 1,
			},
		},
		{
			enabled: !!isActive,
			refetchInterval: 5000, // Check every 5 seconds when active
		},
	);

	// Determine if warning should be shown
	// Show warning only if active but no logs exist yet
	const shouldShowWarning = isActive && (statsLogsCheck?.totalCount ?? 0) === 0;

	// Same query and key as the chart below, so this reads its cache rather
	// than fetching twice.
	const refreshMs = useRefreshInterval("logsSeconds");
	const { data: stats } = api.settings.readStats.useQuery(
		{
			dateRange: {
				start: dateRange.from?.toISOString(),
				end: dateRange.to?.toISOString(),
			},
		},
		{
			enabled: !!isActive,
			refetchInterval: refreshMs,
		},
	);
	const summary = useMemo(() => {
		const hours: { hour: string; count: number }[] = stats ?? [];
		const total = hours.reduce((sum, hour) => sum + hour.count, 0);
		let busiest: (typeof hours)[number] | undefined;
		for (const hour of hours) {
			if (!busiest || hour.count > busiest.count) busiest = hour;
		}
		const activeHours = hours.filter((hour) => hour.count > 0).length;
		return { total, busiest, activeHours };
	}, [stats]);

	useEffect(() => {
		if (logCleanupStatus) {
			setCronExpression(logCleanupStatus.cronExpression || "0 0 * * *");
		}
	}, [logCleanupStatus]);

	const toggleAction = (
		<DialogAction
			title={isActive ? "Deactivate requests" : "Activate requests"}
			description="You will also need to restart Traefik to apply the changes"
			type={isActive ? "destructive" : "default"}
			onClick={async () => {
				await toggleRequests({ enable: !isActive })
					.then(() => {
						refetch();
						toast.success(`Requests ${isActive ? "deactivated" : "activated"}`);
					})
					.catch((err) => {
						toast.error(err.message);
					});
			}}
		>
			<Button variant={isActive ? "outline" : "default"}>
				{isActive ? "Deactivate" : "Activate"}
			</Button>
		</DialogAction>
	);

	return (
		<PageContainer className="pb-10">
			<PageHeader
				title="Requests"
				description="Incoming requests that pass through Traefik."
				actions={isActive ? toggleAction : undefined}
			/>

			{shouldShowWarning && (
				<AlertBlock type="warning">
					After activating, reload Traefik to apply the change. You can reload
					it in{" "}
					<Link to="/dashboard/settings/server" className="text-primary">
						Settings
					</Link>
					.
				</AlertBlock>
			)}

			{isActive && (
				<div className="flex flex-wrap items-center gap-2">
					<Popover>
						<PopoverTrigger asChild>
							<Button
								variant="outline"
								className="w-full justify-start font-normal tabular-nums sm:w-[280px]"
							>
								<CalendarIcon className="size-4 text-muted-foreground" />
								{dateRange.from ? (
									dateRange.to ? (
										<>
											{format(dateRange.from, "LLL dd, y")} –{" "}
											{format(dateRange.to, "LLL dd, y")}
										</>
									) : (
										format(dateRange.from, "LLL dd, y")
									)
								) : (
									<span>Pick a date range</span>
								)}
							</Button>
						</PopoverTrigger>
						<PopoverContent className="w-auto p-0" align="start">
							<Calendar
								mode="range"
								defaultMonth={dateRange.from}
								selected={{
									from: dateRange.from,
									to: dateRange.to,
								}}
								onSelect={(range) => {
									setDateRange({
										from: range?.from,
										to: range?.to,
									});
								}}
								numberOfMonths={2}
							/>
						</PopoverContent>
					</Popover>
					<Button
						variant="ghost"
						onClick={() => setDateRange(getDefaultDateRange())}
					>
						Reset to last 3 days
					</Button>
				</div>
			)}

			<Bento>
				{isActive && (
					<StatStrip>
						<Stat
							label="Requests"
							value={summary.total.toLocaleString()}
							caption="In the selected range"
						/>
						<Stat
							label="Busiest hour"
							value={
								summary.busiest && summary.busiest.count > 0
									? summary.busiest.count.toLocaleString()
									: "—"
							}
							caption={
								summary.busiest && summary.busiest.count > 0
									? format(new Date(summary.busiest.hour), "MMM d, HH:mm")
									: "No requests in range"
							}
						/>
						<Stat
							label="Hours with traffic"
							value={summary.activeHours}
							caption="At least one request"
						/>
						<Stat
							label="Log entries"
							value={(statsLogsCheck?.totalCount ?? 0).toLocaleString()}
							caption="Kept in the access log"
						/>
					</StatStrip>
				)}
				{isActive ? (
					<ChartFrame span={8} title="Requests over time">
						<RequestDistributionChart dateRange={dateRange} />
					</ChartFrame>
				) : (
					<EmptyState
						icon={AlertCircle}
						title="Requests are not activated"
						description="Activate requests to see incoming traffic and how your applications are used. Reload Traefik afterwards for the change to take effect."
						action={toggleAction}
						className={cn(SPAN[8], "min-w-0")}
					/>
				)}
				<Tile
					span={4}
					title="Log cleanup"
					description="At the scheduled time, only the last 1,000 entries of the access log are kept and Traefik reopens its log files."
				>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor="cron">Cleanup schedule</Label>
						<div className="flex flex-wrap items-center gap-2">
							<Input
								id="cron"
								placeholder="0 0 * * *"
								value={cronExpression || ""}
								onChange={(e) => setCronExpression(e.target.value)}
								className="max-w-48 font-mono"
								required
							/>
							<Button
								variant="outline"
								onClick={async () => {
									if (!cronExpression?.trim()) {
										toast.error("Please enter a valid cron expression");
										return;
									}
									try {
										await updateLogCleanup({
											cronExpression: cronExpression,
										});
										toast.success("Log cleanup schedule updated");
									} catch (error) {
										toast.error(
											`Failed to update log cleanup schedule: ${error instanceof Error ? error.message : "Unknown error"}`,
										);
									}
								}}
							>
								Update schedule
							</Button>
						</div>
						<p className="text-[13px] text-muted-foreground">
							Cron expression. The default is daily at midnight (0 0 * * *).
						</p>
					</div>
				</Tile>
			</Bento>

			{isActive && <RequestsTable dateRange={dateRange} />}
		</PageContainer>
	);
};
