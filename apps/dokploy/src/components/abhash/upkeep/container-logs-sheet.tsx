import { FileText, Scissors, Trash2 } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";
import { formatBytes } from "~/components/dashboard/settings/servers/cleanup/server-cleanup";
import { DialogAction } from "~/components/shared/dialog-action";
import { ScrollList } from "~/components/shared/scroll-list";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "~/components/ui/sheet";
import { api } from "~/utils/api";

const KEEP_MB = 10;

type Props = {
	serverId: string | null;
	serverName: string;
	children: ReactNode;
};

export const ContainerLogsSheet = ({
	serverId,
	serverName,
	children,
}: Props) => {
	const [open, setOpen] = useState(false);
	const [filter, setFilter] = useState("");
	const [picked, setPicked] = useState<Set<string>>(new Set());
	const utils = api.useUtils();
	const logs = api.upkeep.containerLogs.useQuery(
		{ serverId },
		{ enabled: open, retry: false, refetchOnWindowFocus: false },
	);
	const policy = api.upkeep.tidyPolicy.useQuery(
		{ serverId },
		{ enabled: open, retry: false, refetchOnWindowFocus: false },
	);
	const capMb =
		policy.data?.enabled && policy.data.containerLogMaxMb > 0
			? policy.data.containerLogMaxMb
			: undefined;
	const shrink = api.upkeep.shrinkContainerLogs.useMutation();

	const rows = useMemo(() => {
		const needle = filter.trim().toLowerCase();
		return (logs.data ?? []).filter(
			(row) =>
				!needle ||
				row.name.toLowerCase().includes(needle) ||
				row.group.toLowerCase().includes(needle),
		);
	}, [logs.data, filter]);
	const total = (logs.data ?? []).reduce((sum, row) => sum + row.bytes, 0);
	const removed = (logs.data ?? []).filter(
		(row) => row.state === "removed" && row.bytes > 0,
	);
	const chosen = picked.size > 0 ? [...picked] : [];
	const chosenBytes = (logs.data ?? [])
		.filter((row) => picked.has(row.id))
		.reduce((sum, row) => sum + row.bytes, 0);

	const toggle = (id: string, on: boolean) =>
		setPicked((current) => {
			const next = new Set(current);
			if (on) next.add(id);
			else next.delete(id);
			return next;
		});

	const apply = async (ids: string[], keepMb: number) => {
		try {
			const result = await shrink.mutateAsync({
				serverId,
				containerIds: ids,
				keepMb,
			});
			toast.success(`Freed ${formatBytes(result.freedBytes)}`);
			setPicked(new Set());
			await Promise.all([
				utils.upkeep.containerLogs.invalidate({ serverId }),
				utils.upkeep.logs.invalidate(),
			]);
		} catch (error) {
			toast.error("Could not trim the logs", {
				description: error instanceof Error ? error.message : String(error),
			});
		}
	};

	return (
		<Sheet
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setPicked(new Set());
			}}
		>
			<SheetTrigger asChild>{children}</SheetTrigger>
			<SheetContent className="flex w-full flex-col gap-0 sm:max-w-2xl">
				<SheetHeader>
					<SheetTitle>Container logs · {serverName}</SheetTitle>
					<SheetDescription>
						What each container has printed, kept by Docker on this server. It
						is what a service's Logs tab shows. Trimming deletes older lines for
						good; the containers keep running.
					</SheetDescription>
				</SheetHeader>
				<div className="flex min-h-0 flex-1 flex-col gap-4 px-4 pb-6">
					<div className="grid grid-cols-3 gap-2">
						<Stat label="Total" value={logs.data ? formatBytes(total) : "…"} />
						<Stat
							label="Containers"
							value={logs.data ? String(logs.data.length) : "…"}
						/>
						<Stat
							label="Cleanup trims above"
							value={capMb ? `${capMb} MB each` : "Off"}
						/>
					</div>
					{capMb ? (
						<p className="text-[13px] text-muted-foreground">
							Nightly cleanup only trims a container once its logs pass {capMb}{" "}
							MB, so smaller ones add up without being touched. Trim them here
							when you need the space.
						</p>
					) : null}
					{removed.length > 0 && (
						<div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/30 p-3 text-[13px]">
							<span>
								{removed.length} log
								{removed.length === 1 ? "" : "s"} belong to containers that no
								longer exist (
								{formatBytes(removed.reduce((s, r) => s + r.bytes, 0))}).
							</span>
							<DialogAction
								title="Delete logs of removed containers?"
								description="Docker usually deletes these with the container. Nothing reads them any more."
								type="destructive"
								onClick={() =>
									apply(
										removed.map((row) => row.id),
										0,
									)
								}
							>
								<Button size="sm" variant="outline">
									Delete
								</Button>
							</DialogAction>
						</div>
					)}
					<div className="flex flex-wrap items-center gap-2">
						<Input
							value={filter}
							onChange={(event) => setFilter(event.target.value)}
							placeholder="Filter by container or service"
							className="h-8 max-w-xs flex-1"
						/>
						<div className="ml-auto flex items-center gap-2">
							<span className="text-[13px] text-muted-foreground tabular-nums">
								{chosen.length > 0
									? `${chosen.length} selected · ${formatBytes(chosenBytes)}`
									: "Select containers to trim"}
							</span>
							<DialogAction
								title={`Keep the last ${KEEP_MB} MB of ${chosen.length} log${chosen.length === 1 ? "" : "s"}?`}
								description={`Older lines are deleted and won't show in Logs again. Rotated log files go too. The containers keep running. Frees up to ${formatBytes(chosenBytes)}.`}
								type="destructive"
								disabled={chosen.length === 0}
								onClick={() => apply(chosen, KEEP_MB)}
							>
								<Button
									size="sm"
									variant="outline"
									disabled={chosen.length === 0 || shrink.isPending}
								>
									<Scissors className="size-3.5" />
									Keep last {KEEP_MB} MB
								</Button>
							</DialogAction>
							<DialogAction
								title={`Clear ${chosen.length} log${chosen.length === 1 ? "" : "s"}?`}
								description="Every line these containers printed so far is deleted. Use this only when you don't need their history to debug anything."
								type="destructive"
								disabled={chosen.length === 0}
								onClick={() => apply(chosen, 0)}
							>
								<Button
									size="sm"
									variant="destructive"
									disabled={chosen.length === 0 || shrink.isPending}
								>
									<Trash2 className="size-3.5" />
									Clear
								</Button>
							</DialogAction>
						</div>
					</div>
					{logs.isPending ? (
						<div className="flex flex-col gap-2">
							{Array.from({ length: 6 }, (_, i) => (
								<div
									key={i}
									className="h-11 animate-pulse rounded-lg bg-muted/60"
								/>
							))}
						</div>
					) : logs.isError ? (
						<p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
							{logs.error.message}
						</p>
					) : rows.length === 0 ? (
						<div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
							<FileText className="size-5" />
							{filter
								? "No container matches the filter."
								: "No container logs on this server."}
						</div>
					) : (
						<ScrollList
							maxHeight="calc(100dvh - 24rem)"
							label="Container logs"
							className="min-h-0 flex-1 rounded-lg border border-border/60"
						>
							<ul className="divide-y divide-border/60">
								{rows.map((row) => {
									const share = total > 0 ? row.bytes / total : 0;
									return (
										<li key={row.id}>
											<label
												htmlFor={`log-${row.id}`}
												className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-muted/40"
											>
												<Checkbox
													id={`log-${row.id}`}
													checked={picked.has(row.id)}
													onCheckedChange={(on) => toggle(row.id, on === true)}
													aria-label={`Select ${row.name}`}
												/>
												<span className="flex min-w-0 flex-1 flex-col gap-1">
													<span className="flex min-w-0 items-center gap-2">
														<span className="truncate text-sm font-medium">
															{row.name}
														</span>
														{row.state !== "running" && (
															<Badge
																variant={
																	row.state === "removed" ? "red" : "blank"
																}
															>
																{row.state}
															</Badge>
														)}
													</span>
													<span className="h-1 w-full overflow-hidden rounded-full bg-muted">
														<span
															className="block h-full rounded-full bg-primary/60"
															style={{ width: `${Math.max(2, share * 100)}%` }}
														/>
													</span>
													{row.group && (
														<span className="truncate text-xs text-muted-foreground">
															{row.group}
														</span>
													)}
												</span>
												<span className="flex shrink-0 flex-col items-end">
													<span className="text-sm tabular-nums">
														{formatBytes(row.bytes)}
													</span>
													<span className="text-xs text-muted-foreground">
														{row.files} file{row.files === 1 ? "" : "s"}
													</span>
												</span>
											</label>
										</li>
									);
								})}
							</ul>
						</ScrollList>
					)}
				</div>
			</SheetContent>
		</Sheet>
	);
};

const Stat = ({ label, value }: { label: string; value: string }) => (
	<div className="flex flex-col gap-0.5 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
		<span className="text-xs text-muted-foreground">{label}</span>
		<span className="text-sm font-medium tabular-nums">{value}</span>
	</div>
);
