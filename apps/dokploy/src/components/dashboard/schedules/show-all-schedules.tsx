import { Link } from "@tanstack/react-router";
import {
	CalendarClock,
	Loader2,
	PlayIcon,
	SearchIcon,
	SearchX,
	Trash2,
	XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { HandleSchedules } from "~/components/dashboard/application/schedules/handle-schedules";
import { DateTooltip } from "~/components/shared/date-tooltip";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState, StatTile } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { useScopedPermissions } from "~/hooks/use-permissions";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { StatusLabel } from "../deployments/status-label";

type ScheduleRow = RouterOutputs["schedule"]["allForOrganization"][number];

type TypeFilter = "all" | ScheduleRow["scheduleType"];

const TYPE_LABELS: Record<string, string> = {
	application: "Application",
	compose: "Compose",
	server: "Server",
	"dokploy-server": "Host",
	postgres: "PostgreSQL",
	mysql: "MySQL",
	mariadb: "MariaDB",
	mongo: "MongoDB",
	redis: "Redis",
	libsql: "libSQL",
};

/** Where a schedule row points, as a single human-readable string. */
const describeTarget = (schedule: ScheduleRow) => {
	const { target } = schedule;
	if (schedule.scheduleType === "dokploy-server") return "Dokploy host";
	if (schedule.scheduleType === "server") {
		return target.serverName ?? "Unknown server";
	}
	const project = target.projectName ?? "Unknown project";
	const service = target.serviceName ?? "Unknown service";
	return `${project} / ${service}`;
};

/**
 * Link to the owning service page when we have every id the route needs.
 * Returns null when we do not, so the caller renders plain text rather than a
 * link that would 404.
 */
const buildServiceHref = (schedule: ScheduleRow) => {
	const { target } = schedule;
	if (!target.projectId || !target.environmentId || !target.serviceId) {
		return null;
	}
	return `/dashboard/project/${target.projectId}/environment/${target.environmentId}/services/${schedule.scheduleType}/${target.serviceId}`;
};

const LastRunBadge = ({ schedule }: { schedule: ScheduleRow }) => {
	if (!schedule.lastRun) {
		return <span className="text-muted-foreground">Never</span>;
	}
	const { status, createdAt } = schedule.lastRun;
	return (
		<div className="flex flex-col">
			<StatusLabel status={status ?? "unknown"} />
			<DateTooltip date={createdAt} className="text-xs text-muted-foreground" />
		</div>
	);
};

export const ShowAllSchedules = () => {
	const utils = api.useUtils();
	const {
		data: schedules,
		isLoading,
		error,
	} = api.schedule.allForOrganization.useQuery();

	const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
	const [search, setSearch] = useState("");
	const [runningId, setRunningId] = useState<string | null>(null);

	const { mutateAsync: updateSchedule } = api.schedule.update.useMutation();
	const { mutateAsync: deleteSchedule } = api.schedule.delete.useMutation();
	const { mutateAsync: runManually } = api.schedule.runManually.useMutation();

	const rows = useMemo(() => {
		const all = schedules ?? [];
		const term = search.trim().toLowerCase();
		return all.filter((schedule) => {
			if (typeFilter !== "all" && schedule.scheduleType !== typeFilter) {
				return false;
			}
			if (!term) return true;
			return (
				schedule.name.toLowerCase().includes(term) ||
				describeTarget(schedule).toLowerCase().includes(term)
			);
		});
	}, [schedules, typeFilter, search]);

	const stats = useMemo(() => {
		const all = schedules ?? [];
		return {
			total: all.length,
			enabled: all.filter((schedule) => schedule.enabled).length,
			neverRan: all.filter((schedule) => !schedule.lastRun).length,
			failing: all.filter((schedule) => schedule.lastRun?.status === "error")
				.length,
		};
	}, [schedules]);

	const refresh = async () => {
		await utils.schedule.allForOrganization.invalidate();
	};

	const toggleEnabled = async (schedule: ScheduleRow, enabled: boolean) => {
		try {
			await updateSchedule({
				scheduleId: schedule.scheduleId,
				name: schedule.name,
				cronExpression: schedule.cronExpression,
				command: schedule.command,
				scheduleType: schedule.scheduleType,
				shellType: schedule.shellType,
				enabled,
			});
			await refresh();
			toast.success(enabled ? "Schedule enabled" : "Schedule disabled");
		} catch (mutationError) {
			toast.error(
				mutationError instanceof Error
					? mutationError.message
					: "Failed to update the schedule",
			);
		}
	};

	const runNow = async (schedule: ScheduleRow) => {
		setRunningId(schedule.scheduleId);
		try {
			const result = await runManually({ scheduleId: schedule.scheduleId });
			await refresh();
			if (result.status === "error") {
				toast.error(`${schedule.name} finished with an error`);
			} else {
				toast.success(`${schedule.name} ran successfully`);
			}
		} catch (mutationError) {
			toast.error(
				mutationError instanceof Error
					? mutationError.message
					: "Failed to run the schedule",
			);
		} finally {
			setRunningId(null);
		}
	};

	const removeSchedule = async (schedule: ScheduleRow) => {
		try {
			await deleteSchedule({ scheduleId: schedule.scheduleId });
			await refresh();
			toast.success("Schedule deleted");
		} catch (mutationError) {
			toast.error(
				mutationError instanceof Error
					? mutationError.message
					: "Failed to delete the schedule",
			);
		}
	};

	if (error) {
		return (
			<EmptyState
				icon={XCircle}
				title="Schedules didn't load"
				description={error.message}
			/>
		);
	}

	return (
		<div className="flex w-full flex-col gap-6">
			{stats.total > 0 && (
				<Bento>
					<StatTile label="Schedules" value={stats.total} />
					<StatTile
						label="Enabled"
						value={stats.enabled}
						hint={
							stats.total - stats.enabled > 0
								? `${stats.total - stats.enabled} paused`
								: "None paused"
						}
					/>
					<StatTile
						label="Failing last run"
						value={
							<span className={cn(stats.failing > 0 && "text-status-failed")}>
								{stats.failing}
							</span>
						}
					/>
					<StatTile label="Never ran" value={stats.neverRan} />
				</Bento>
			)}

			<div className="flex flex-col gap-3">
				<div className="flex flex-wrap items-center gap-2">
					<div className="relative w-full sm:w-64">
						<Input
							placeholder="Search name or target"
							aria-label="Search schedules"
							className="pl-8"
							value={search}
							onChange={(event) => setSearch(event.target.value)}
						/>
						<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
					</div>
					<Select
						value={typeFilter}
						onValueChange={(value) => setTypeFilter(value as TypeFilter)}
					>
						<SelectTrigger className="w-44" aria-label="Schedule type">
							<SelectValue placeholder="All types" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All types</SelectItem>
							<SelectItem value="application">Application</SelectItem>
							<SelectItem value="compose">Compose</SelectItem>
							<SelectItem value="server">Server</SelectItem>
							<SelectItem value="dokploy-server">Host</SelectItem>
						</SelectContent>
					</Select>
				</div>
				<div>
					{isLoading ? (
						<ListSkeleton rowHeight={57} columns={4} />
					) : rows.length === 0 ? (
						(schedules?.length ?? 0) === 0 ? (
							<EmptyState
								icon={CalendarClock}
								title="No schedules yet"
								description="Application and compose schedules are created from each service's Schedules tab. Server and host schedules are created from the Host schedules tab."
							/>
						) : (
							<EmptyState
								icon={SearchX}
								title="No schedules match"
								description="Try another name, or set the type back to all."
							/>
						)
					) : (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead className="pl-0">Name</TableHead>
									<TableHead className="hidden lg:table-cell">Type</TableHead>
									<TableHead className="hidden md:table-cell">Target</TableHead>
									<TableHead className="hidden sm:table-cell">
										Schedule
									</TableHead>
									<TableHead className="hidden sm:table-cell">
										Last run
									</TableHead>
									<TableHead>Enabled</TableHead>
									<TableHead className="w-px pr-0">
										<span className="sr-only">Actions</span>
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{rows.map((schedule) => {
									const href = buildServiceHref(schedule);
									const targetLabel = describeTarget(schedule);
									return (
										<TableRow key={schedule.scheduleId}>
											<TableCell className="max-w-[16rem] pl-0">
												<div className="flex flex-col">
													<span className="truncate font-medium">
														{schedule.name}
													</span>
													{schedule.description ? (
														<span className="truncate text-xs text-muted-foreground">
															{schedule.description}
														</span>
													) : null}
												</div>
											</TableCell>
											<TableCell className="hidden text-muted-foreground lg:table-cell">
												{TYPE_LABELS[schedule.scheduleType] ??
													schedule.scheduleType}
											</TableCell>
											<TableCell className="hidden max-w-[16rem] md:table-cell">
												{href ? (
													<Link
														to={href}
														className="block truncate underline-offset-4 hover:underline"
													>
														{targetLabel}
													</Link>
												) : (
													<span className="block truncate">{targetLabel}</span>
												)}
											</TableCell>
											<TableCell className="hidden sm:table-cell">
												<div className="flex flex-col">
													<code className="font-mono text-xs">
														{schedule.cronExpression}
													</code>
													<span className="text-xs text-muted-foreground">
														{schedule.timezone ?? "UTC"}
													</span>
												</div>
											</TableCell>
											<TableCell className="hidden sm:table-cell">
												<LastRunBadge schedule={schedule} />
											</TableCell>
											<ScheduleControls
												schedule={schedule}
												running={runningId === schedule.scheduleId}
												onToggle={(checked) => toggleEnabled(schedule, checked)}
												onRun={() => runNow(schedule)}
												onRemove={() => removeSchedule(schedule)}
											/>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					)}
				</div>
			</div>
		</div>
	);
};

/**
 * Switch, run, edit and delete for one schedule, each shown only when the
 * server would accept it: a service's schedule follows the rights on that
 * service, host and server schedules are for owners and admins.
 */
const ScheduleControls = ({
	schedule,
	running,
	onToggle,
	onRun,
	onRemove,
}: {
	schedule: ScheduleRow;
	running: boolean;
	onToggle: (checked: boolean) => void;
	onRun: () => void;
	onRemove: () => void;
}) => {
	const serviceId = schedule.applicationId ?? schedule.composeId ?? undefined;
	const { data: auth } = api.user.get.useQuery();
	const { data: permissions } = useScopedPermissions(
		serviceId ? { serviceId } : null,
	);
	const allowed =
		!!serviceId || auth?.role === "owner" || auth?.role === "admin";
	const canRun = allowed && !!permissions?.schedule.create;
	const canUpdate = allowed && !!permissions?.schedule.update;
	const canDelete = allowed && !!permissions?.schedule.delete;
	return (
		<>
			<TableCell>
				<Switch
					aria-label={`Enable ${schedule.name}`}
					checked={schedule.enabled}
					disabled={!canUpdate}
					onCheckedChange={onToggle}
				/>
			</TableCell>
			<TableCell className="pr-0">
				<div className="flex items-center justify-end gap-1">
					{canRun && (
						<Button
							variant="ghost"
							size="icon"
							title="Run now"
							aria-label={`Run ${schedule.name} now`}
							disabled={running}
							onClick={onRun}
						>
							{running ? (
								<Loader2 className="size-4 animate-spin" />
							) : (
								<PlayIcon className="size-4" />
							)}
						</Button>
					)}
					{canUpdate && (
						<HandleSchedules
							scheduleId={schedule.scheduleId}
							scheduleType={schedule.scheduleType}
						/>
					)}
					{canDelete && (
						<DialogAction
							title="Delete schedule"
							description="This removes the schedule permanently. The service itself is not affected."
							type="destructive"
							onClick={onRemove}
						>
							<Button
								variant="danger"
								size="icon"
								title="Delete"
								aria-label={`Delete ${schedule.name}`}
							>
								<Trash2 className="size-4" />
							</Button>
						</DialogAction>
					)}
				</div>
			</TableCell>
		</>
	);
};
