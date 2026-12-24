import { format } from "date-fns";
import { AlertCircle, ServerIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
	ChartFrame,
	Stat,
	StatStrip,
} from "~/components/dashboard/analytics/observe-ui";
import { AlertBlock } from "~/components/shared/alert-block";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState, Tile } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api, type RouterOutputs } from "~/utils/api";
import { RequestDistributionChart } from "./request-distribution-chart";
import { RequestsTable } from "./requests-table";

export type LogEntry = RouterOutputs["accessLog"]["rows"]["data"][number];

const HOST = "host";
const SERVER_KEY = "requests-server";
const HOUR = 60 * 60_000;

const WINDOWS = [
	{ value: "1h", label: "Last hour", ms: HOUR },
	{ value: "24h", label: "Last 24 hours", ms: 24 * HOUR },
	{ value: "3d", label: "Last 3 days", ms: 3 * 24 * HOUR },
	{ value: "7d", label: "Last 7 days", ms: 7 * 24 * HOUR },
	{ value: "14d", label: "Last 14 days", ms: 14 * 24 * HOUR },
];

const readServer = () => {
	try {
		return localStorage.getItem(SERVER_KEY) ?? HOST;
	} catch {
		return HOST;
	}
};

/** The end of the current minute, so new requests keep coming in. */
const useMinute = () => {
	const next = () => Math.ceil(Date.now() / 60_000) * 60_000;
	const [minute, setMinute] = useState(next);
	useEffect(() => {
		const timer = setInterval(() => setMinute(next()), 15_000);
		return () => clearInterval(timer);
	}, []);
	return minute;
};

export const ShowRequests = () => {
	const [picked, setPicked] = useState(readServer);
	const [window, setWindow] = useState("24h");
	const { data: servers } = api.server.all.useQuery();
	const known = servers?.some((server) => server.serverId === picked);
	const server = picked === HOST || (servers && !known) ? HOST : picked;
	const serverId = server === HOST ? null : server;

	const status = api.accessLog.status.useQuery({ serverId });
	const isActive = status.data?.on;
	const { mutateAsync: toggleRequests } =
		api.settings.toggleRequests.useMutation();

	const { data: logCleanupStatus, refetch: refetchCleanup } =
		api.settings.getLogCleanupStatus.useQuery();
	const { mutateAsync: updateLogCleanup } =
		api.settings.updateLogCleanup.useMutation();
	const [cronExpression, setCronExpression] = useState<string | null>(null);

	const end = useMinute();
	const range = useMemo(() => {
		const span = WINDOWS.find((entry) => entry.value === window)?.ms ?? HOUR;
		return {
			start: new Date(end - span).toISOString(),
			end: new Date(end).toISOString(),
		};
	}, [end, window]);

	const hours = api.accessLog.hours.useQuery(
		{ serverId, ...range },
		{ enabled: !!isActive },
	);
	// Kept while the range moves on, but never shown for another server.
	const [shown, setShown] = useState<{
		key: string;
		data: { hour: string; count: number }[];
	}>();
	const key = `${server}:${window}`;
	useEffect(() => {
		if (hours.data) setShown({ key, data: hours.data });
	}, [hours.data, key]);
	const stats = hours.data ?? (shown?.key === key ? shown.data : undefined);

	const summary = useMemo(() => {
		if (!stats) return null;
		const total = stats.reduce((sum, hour) => sum + hour.count, 0);
		let busiest: (typeof stats)[number] | undefined;
		for (const hour of stats) {
			if (!busiest || hour.count > busiest.count) busiest = hour;
		}
		return { total, busiest, activeHours: stats.length };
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
						void status.refetch();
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

	const cleanupOn = !!logCleanupStatus?.enabled;
	const saveCleanup = async (value: string | null) => {
		try {
			await updateLogCleanup({ cronExpression: value });
			await refetchCleanup();
			toast.success(value ? "Log cleanup schedule updated" : "Cleanup is off");
		} catch (error) {
			toast.error(
				`Failed to update log cleanup: ${error instanceof Error ? error.message : "Unknown error"}`,
			);
		}
	};

	return (
		<PageContainer className="pb-10">
			<PageHeader
				title="Requests"
				description="Web requests that reach your sites, server by server."
				actions={isActive && !serverId ? toggleAction : undefined}
			/>

			<div className="flex flex-wrap items-center gap-2">
				<Select
					value={server}
					onValueChange={(value) => {
						setPicked(value);
						try {
							localStorage.setItem(SERVER_KEY, value);
						} catch {}
					}}
				>
					<SelectTrigger className="w-full sm:w-64" aria-label="Server">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={HOST}>Dokploy server</SelectItem>
						{(servers ?? []).map((entry) => (
							<SelectItem key={entry.serverId} value={entry.serverId}>
								{entry.name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Select value={window} onValueChange={setWindow}>
					<SelectTrigger className="w-full sm:w-44" aria-label="Time range">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{WINDOWS.map((entry) => (
							<SelectItem key={entry.value} value={entry.value}>
								{entry.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			{status.isPending ? (
				<ListSkeleton rowHeight={56} columns={4} />
			) : status.isError ? (
				<AlertBlock type="error">{status.error.message}</AlertBlock>
			) : !isActive ? (
				serverId ? (
					<EmptyState
						icon={ServerIcon}
						title="This server keeps no access log"
						description="Its Traefik configuration has no accessLog section, so requests are not recorded here."
					/>
				) : (
					<EmptyState
						icon={AlertCircle}
						title="Requests are not activated"
						description="Activate requests to see incoming traffic. Reload Traefik afterwards for the change to take effect."
						action={toggleAction}
					/>
				)
			) : (
				<>
					<Bento>
						<StatStrip>
							<Stat
								label="Requests"
								value={summary ? summary.total.toLocaleString() : "…"}
								caption="In the selected range"
							/>
							<Stat
								label="Busiest hour"
								value={summary?.busiest?.count.toLocaleString() ?? "—"}
								caption={
									summary?.busiest
										? format(new Date(summary.busiest.hour), "MMM d, HH:mm")
										: "No requests in range"
								}
							/>
							<Stat
								label="Hours with traffic"
								value={summary?.activeHours ?? "…"}
								caption="At least one request"
							/>
						</StatStrip>
						<ChartFrame span={serverId ? 12 : 8} title="Requests over time">
							{hours.isError ? (
								<AlertBlock type="error">{hours.error.message}</AlertBlock>
							) : (
								<RequestDistributionChart data={stats ?? []} />
							)}
						</ChartFrame>
						{!serverId && (
							<Tile
								span={4}
								title="Log cleanup"
								description={
									cleanupOn
										? "At the scheduled time, only the last 1,000 entries of the access log are kept."
										: "Off. Dokploy doesn't shorten the access log."
								}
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
										/>
										<Button
											variant="outline"
											disabled={!cronExpression?.trim()}
											onClick={() => saveCleanup(cronExpression)}
										>
											{cleanupOn ? "Update schedule" : "Turn on"}
										</Button>
										{cleanupOn && (
											<Button variant="ghost" onClick={() => saveCleanup(null)}>
												Turn off
											</Button>
										)}
									</div>
								</div>
							</Tile>
						)}
					</Bento>
					<RequestsTable key={server} serverId={serverId} range={range} />
				</>
			)}
		</PageContainer>
	);
};
