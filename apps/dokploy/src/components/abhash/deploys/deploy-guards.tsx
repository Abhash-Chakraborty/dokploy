import { formatDistanceToNow } from "date-fns";
import {
	CalendarClock,
	Check,
	PauseCircle,
	Plus,
	Repeat,
	ShieldCheck,
	Trash2,
	X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState, StatTile, Tile } from "~/components/shared/layout";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "~/components/ui/sheet";
import { Switch } from "~/components/ui/switch";
import { api, type RouterOutputs } from "~/utils/api";
import { OverrideFreezeDialog } from "./override-freeze";

type Window = RouterOutputs["deploys"]["guards"]["freezeWindows"][number];

const DAYS = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
];

const localZone = () =>
	Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const newId = () => Math.random().toString(36).slice(2, 10);

const weekend = (): Window => ({
	id: newId(),
	kind: "weekly",
	startDay: 5,
	startTime: "18:00",
	endDay: 1,
	endTime: "09:00",
	timeZone: localZone(),
	reason: "Weekend freeze",
});

const oneOff = (): Window => {
	const start = new Date();
	start.setMinutes(0, 0, 0);
	start.setHours(start.getHours() + 1);
	const end = new Date(start.getTime() + 24 * 3_600_000);
	return {
		id: newId(),
		kind: "once",
		startsAt: start.toISOString(),
		endsAt: end.toISOString(),
		reason: "Release freeze",
	};
};

/** `datetime-local` wants local wall time without a zone. */
const toLocalInput = (iso: string) => {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	const offset = date.getTimezoneOffset() * 60_000;
	return new Date(date.getTime() - offset).toISOString().slice(0, 16);
};

const DaySelect = ({
	value,
	onChange,
	disabled,
	label,
}: {
	value: number;
	onChange: (day: number) => void;
	disabled: boolean;
	label: string;
}) => (
	<Select
		value={String(value)}
		onValueChange={(next) => onChange(Number(next))}
		disabled={disabled}
	>
		<SelectTrigger className="w-32" aria-label={label}>
			<SelectValue />
		</SelectTrigger>
		<SelectContent>
			{DAYS.map((name, index) => (
				<SelectItem key={name} value={String(index)}>
					{name}
				</SelectItem>
			))}
		</SelectContent>
	</Select>
);

const WindowRow = ({
	window,
	onChange,
	onRemove,
	disabled,
}: {
	window: Window;
	onChange: (next: Window) => void;
	onRemove: () => void;
	disabled: boolean;
}) => (
	<li className="flex flex-col gap-2.5 py-3 first:pt-0 last:pb-0 animate-in fade-in-0 slide-in-from-top-1 duration-200">
		<div className="flex items-center gap-2">
			{window.kind === "weekly" ? (
				<Repeat className="size-4 shrink-0 text-sky-500" aria-hidden />
			) : (
				<CalendarClock
					className="size-4 shrink-0 text-violet-500"
					aria-hidden
				/>
			)}
			<Input
				value={window.reason}
				onChange={(event) =>
					onChange({ ...window, reason: event.target.value })
				}
				placeholder="Why deploys stop"
				aria-label="Reason"
				disabled={disabled}
				className="h-8 flex-1"
			/>
			{!disabled && (
				<Button
					variant="ghost"
					size="icon"
					className="size-8"
					aria-label="Remove window"
					onClick={onRemove}
				>
					<Trash2 className="size-4" />
				</Button>
			)}
		</div>
		{window.kind === "weekly" ? (
			<div className="flex flex-wrap items-center gap-2 pl-6 text-[13px] text-muted-foreground">
				From
				<DaySelect
					label="Start day"
					value={window.startDay}
					disabled={disabled}
					onChange={(startDay) => onChange({ ...window, startDay })}
				/>
				<Input
					type="time"
					aria-label="Start time"
					value={window.startTime}
					disabled={disabled}
					onChange={(event) =>
						onChange({ ...window, startTime: event.target.value })
					}
					className="h-9 w-28"
				/>
				to
				<DaySelect
					label="End day"
					value={window.endDay}
					disabled={disabled}
					onChange={(endDay) => onChange({ ...window, endDay })}
				/>
				<Input
					type="time"
					aria-label="End time"
					value={window.endTime}
					disabled={disabled}
					onChange={(event) =>
						onChange({ ...window, endTime: event.target.value })
					}
					className="h-9 w-28"
				/>
				<Input
					aria-label="Time zone"
					value={window.timeZone}
					disabled={disabled}
					onChange={(event) =>
						onChange({ ...window, timeZone: event.target.value })
					}
					className="h-9 w-44 font-mono text-xs"
				/>
			</div>
		) : (
			<div className="flex flex-wrap items-center gap-2 pl-6 text-[13px] text-muted-foreground">
				From
				<Input
					type="datetime-local"
					aria-label="Starts"
					value={toLocalInput(window.startsAt)}
					disabled={disabled}
					onChange={(event) =>
						onChange({
							...window,
							startsAt: new Date(event.target.value).toISOString(),
						})
					}
					className="h-9 w-52"
				/>
				to
				<Input
					type="datetime-local"
					aria-label="Ends"
					value={toLocalInput(window.endsAt)}
					disabled={disabled}
					onChange={(event) =>
						onChange({
							...window,
							endsAt: new Date(event.target.value).toISOString(),
						})
					}
					className="h-9 w-52"
				/>
				<span>your local time</span>
			</div>
		)}
	</li>
);

export const DeployGuardsSheet = ({
	environmentId,
	environmentName,
}: {
	environmentId: string;
	environmentName?: string;
}) => {
	const [open, setOpen] = useState(false);
	const utils = api.useUtils();
	const { data, isPending } = api.deploys.guards.useQuery(
		{ environmentId },
		{ refetchInterval: open ? 10_000 : 60_000 },
	);
	const save = api.deploys.setGuards.useMutation();
	const drop = api.deploys.heldDrop.useMutation();
	const decide = api.agents.approvals.decide.useMutation();
	const [windows, setWindows] = useState<Window[]>([]);
	const [dirty, setDirty] = useState(false);
	const [releasing, setReleasing] = useState<{
		id: string;
		name: string;
	} | null>(null);

	useEffect(() => {
		if (data && !dirty) setWindows(data.freezeWindows);
	}, [data, dirty]);

	const canEdit = data?.canEdit ?? false;
	const refresh = () => utils.deploys.guards.invalidate({ environmentId });

	const persist = async (next: {
		freezeWindows?: Window[];
		requireApproval?: boolean;
	}) => {
		try {
			await save.mutateAsync({
				environmentId,
				freezeWindows: next.freezeWindows ?? data?.freezeWindows ?? [],
				requireApproval: next.requireApproval ?? data?.requireApproval ?? false,
			});
			setDirty(false);
			await refresh();
			toast.success("Saved");
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Could not save");
		}
	};

	const edit = (next: Window[]) => {
		setWindows(next);
		setDirty(true);
	};

	const removeWindow = (window: Window) => {
		const before = windows;
		edit(windows.filter((w) => w.id !== window.id));
		toast("Window removed", {
			description: "Save to apply.",
			action: { label: "Undo", onClick: () => setWindows(before) },
		});
	};

	return (
		<Sheet open={open} onOpenChange={setOpen}>
			<SheetTrigger asChild>
				<Button variant="outline">
					<ShieldCheck className="size-4 text-emerald-500" />
					Deploy guards
					{data?.frozen && (
						<span className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
							<span className="size-1.5 rounded-full bg-amber-500" />
							Frozen
						</span>
					)}
					{!data?.frozen && (data?.held.length ?? 0) > 0 && (
						<span className="rounded-full bg-muted px-1.5 text-xs tabular-nums">
							{data?.held.length}
						</span>
					)}
				</Button>
			</SheetTrigger>
			<SheetContent className="flex w-full flex-col gap-0 sm:max-w-3xl">
				<SheetHeader>
					<SheetTitle>Deploy guards</SheetTitle>
					<SheetDescription>
						When deploys to {environmentName ?? "this environment"} stop, and
						who has to approve them. Applies to applications and compose.
					</SheetDescription>
				</SheetHeader>
				<div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-6">
					{isPending || !data ? (
						<Bento>
							<TileSkeleton span={12} lines={2} />
							<TileSkeleton span={6} />
							<TileSkeleton span={6} />
						</Bento>
					) : (
						<Bento>
							<StatTile
								label="Right now"
								value={data.frozen ? "Frozen" : "Open"}
								hint={
									data.frozen
										? `${data.frozen.reason || "Freeze"} · ends ${formatDistanceToNow(new Date(data.frozen.endsAt), { addSuffix: true })}`
										: "Deploys go through"
								}
							/>
							<StatTile
								label="Freeze windows"
								value={data.freezeWindows.length}
								hint="Weekly and one-off"
							/>
							<StatTile
								label="Held by a freeze"
								value={data.held.length}
								hint="Pushes waiting to deploy"
							/>
							<StatTile
								label="Waiting for approval"
								value={data.approvals.length}
								hint={
									data.requireApproval ? "Approval is on" : "Approval is off"
								}
							/>

							<Tile
								span={12}
								title="Deploys need approval"
								description="Members' deploys become requests. An owner or admin approves, then it deploys. Owners and admins deploy straight away."
								actions={
									<Switch
										aria-label="Deploys need approval"
										checked={data.requireApproval}
										disabled={!canEdit || save.isPending}
										onCheckedChange={(checked) =>
											void persist({ requireApproval: checked })
										}
									/>
								}
							>
								{data.approvals.length === 0 ? (
									<p className="text-[13px] text-muted-foreground">
										{data.requireApproval
											? "No requests waiting. They show here and under Agents."
											: "Turn it on for environments like production."}
									</p>
								) : (
									<ul className="flex flex-col divide-y divide-border/70">
										{data.approvals.map((approval) => (
											<li
												key={approval.id}
												className="flex min-h-12 items-center gap-2 py-2.5 first:pt-0 last:pb-0"
											>
												<div className="min-w-0 flex-1">
													<p className="truncate text-sm font-medium">
														{approval.summary}
													</p>
													<p className="truncate text-[13px] text-muted-foreground">
														{approval.requester} ·{" "}
														{formatDistanceToNow(new Date(approval.createdAt), {
															addSuffix: true,
														})}
													</p>
												</div>
												{canEdit && (
													<>
														<Button
															variant="outline"
															size="sm"
															isLoading={decide.isPending}
															onClick={async () => {
																await decide
																	.mutateAsync({
																		id: approval.id,
																		approve: true,
																	})
																	.then(() =>
																		toast.success("Approved, deploying"),
																	)
																	.catch((error: Error) =>
																		toast.error(error.message),
																	);
																await refresh();
															}}
														>
															<Check className="size-4" /> Approve
														</Button>
														<Button
															variant="ghost"
															size="sm"
															onClick={async () => {
																await decide
																	.mutateAsync({
																		id: approval.id,
																		approve: false,
																	})
																	.then(() => toast.success("Rejected"))
																	.catch((error: Error) =>
																		toast.error(error.message),
																	);
																await refresh();
															}}
														>
															<X className="size-4" /> Reject
														</Button>
													</>
												)}
											</li>
										))}
									</ul>
								)}
							</Tile>

							<Tile
								span={12}
								title="Freeze windows"
								description="Deploys are refused while a window is open. Pushes and webhooks wait in the held list instead."
								actions={
									canEdit && (
										<div className="flex flex-wrap gap-2">
											<Button
												variant="outline"
												size="sm"
												onClick={() => edit([...windows, weekend()])}
											>
												<Plus className="size-4" /> Weekly
											</Button>
											<Button
												variant="outline"
												size="sm"
												onClick={() => edit([...windows, oneOff()])}
											>
												<Plus className="size-4" /> One-off
											</Button>
										</div>
									)
								}
								footer={
									dirty && canEdit ? (
										<div className="flex items-center justify-end gap-2">
											<Button
												variant="ghost"
												size="sm"
												onClick={() => {
													setDirty(false);
													setWindows(data.freezeWindows);
												}}
											>
												Discard
											</Button>
											<Button
												size="sm"
												isLoading={save.isPending}
												onClick={() => void persist({ freezeWindows: windows })}
											>
												Save windows
											</Button>
										</div>
									) : undefined
								}
							>
								{windows.length === 0 ? (
									<EmptyState
										icon={CalendarClock}
										title="No freeze windows"
										description="Deploys can go out any time."
										hints={[
											"Add a weekly window, for example Friday 18:00 to Monday 09:00.",
											"Add a one-off window around a launch or an audit.",
											"Admins can still deploy during a freeze by giving a reason.",
										]}
									/>
								) : (
									<ul className="flex flex-col divide-y divide-border/70">
										{windows.map((window) => (
											<WindowRow
												key={window.id}
												window={window}
												disabled={!canEdit}
												onRemove={() => removeWindow(window)}
												onChange={(next) =>
													edit(
														windows.map((w) => (w.id === next.id ? next : w)),
													)
												}
											/>
										))}
									</ul>
								)}
							</Tile>

							<Tile
								span={12}
								title="Held by a freeze"
								description="Pushes and webhook deploys that arrived during a freeze. They don't start on their own."
							>
								{data.held.length === 0 ? (
									<EmptyState
										icon={PauseCircle}
										title="Nothing held"
										description="When a push arrives during a freeze, it waits here with Deploy now and Drop."
									/>
								) : (
									<ul className="flex flex-col divide-y divide-border/70">
										{data.held.map((held) => (
											<li
												key={held.id}
												className="flex min-h-12 flex-wrap items-center gap-2 py-2.5 first:pt-0 last:pb-0"
											>
												<div className="min-w-0 flex-1">
													<p className="truncate text-sm font-medium">
														{held.serviceName}
														<span className="font-normal text-muted-foreground">
															{" "}
															· {String(held.job.titleLog ?? "Deploy")}
														</span>
													</p>
													<p className="truncate text-[13px] text-muted-foreground">
														{held.reason} ·{" "}
														{formatDistanceToNow(new Date(held.createdAt), {
															addSuffix: true,
														})}
													</p>
												</div>
												{canEdit && (
													<>
														<Button
															variant="outline"
															size="sm"
															onClick={() =>
																setReleasing({
																	id: held.id,
																	name: held.serviceName,
																})
															}
														>
															Deploy now
														</Button>
														<DialogAction
															title={`Drop the held deploy of ${held.serviceName}?`}
															description="It won't deploy. The next push deploys as usual once the freeze ends."
															type="destructive"
															onClick={async () => {
																await drop
																	.mutateAsync({ id: held.id })
																	.then(() => toast.success("Dropped"))
																	.catch((error: Error) =>
																		toast.error(error.message),
																	);
																await refresh();
															}}
														>
															<Button variant="ghost" size="sm">
																Drop
															</Button>
														</DialogAction>
													</>
												)}
											</li>
										))}
									</ul>
								)}
							</Tile>
						</Bento>
					)}
				</div>
				{releasing && (
					<OverrideFreezeDialog
						open={!!releasing}
						onOpenChange={(next) => !next && setReleasing(null)}
						title={`Deploy ${releasing.name} now`}
						target={{ kind: "held", id: releasing.id }}
						onDone={() => void refresh()}
					/>
				)}
			</SheetContent>
		</Sheet>
	);
};
