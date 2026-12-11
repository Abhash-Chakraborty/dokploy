import { toast } from "sonner";
import { BuildsConcurrency } from "~/components/dashboard/settings/servers/actions/builds-concurrency";
import { SettingRow, Tile } from "~/components/shared/layout";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

const Meter = ({ label, value }: { label: string; value?: number }) => {
	const tone =
		value === undefined
			? "bg-muted-foreground/30"
			: value >= 95
				? "bg-status-failed"
				: value >= 80
					? "bg-status-restarting"
					: "bg-status-running";
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<div className="flex items-baseline justify-between text-[13px]">
				<span className="text-muted-foreground">{label}</span>
				<span className="font-mono tabular-nums">
					{value === undefined ? "–" : `${value}%`}
				</span>
			</div>
			<div className="h-1.5 overflow-hidden rounded-full bg-muted">
				<div
					className={cn(
						"h-full rounded-full transition-[width] duration-300",
						tone,
					)}
					style={{ width: `${Math.min(100, value ?? 0)}%` }}
				/>
			</div>
		</div>
	);
};

/** What the Dokploy host itself does: build, run services, or both. */
export const HostRoles = () => {
	const utils = api.useUtils();
	const { data } = api.platformDefaults.hostRoles.useQuery(undefined, {
		refetchInterval: 30_000,
	});
	const save = api.platformDefaults.saveHostRoles.useMutation({
		onSuccess: () => utils.platformDefaults.hostRoles.invalidate(),
		onError: (error) => toast.error(error.message),
	});
	const roles = { build: data?.build ?? true, deploy: data?.deploy ?? true };
	const set = (patch: Partial<typeof roles>) =>
		save.mutate({ ...roles, ...patch });
	const load = data?.pressure
		? Math.round(data.pressure.loadPerCore * 100)
		: undefined;

	return (
		<Tile
			span={12}
			title="This server"
			description="The machine Dokploy runs on. It needs no SSH to build or run services."
		>
			<div className="grid gap-x-10 gap-y-2 @3xl/bento:grid-cols-2">
				<div className="flex flex-col divide-y divide-border/60">
					<SettingRow
						htmlFor="host-builds"
						label="Takes builds"
						description="Apps can pick it as their build server, and Least busy build server can choose it."
						control={
							<Switch
								id="host-builds"
								checked={roles.build}
								disabled={!data || save.isPending}
								onCheckedChange={(build) => set({ build })}
							/>
						}
					/>
					<SettingRow
						htmlFor="host-deploys"
						label="Runs services"
						description="Turn off to keep new services on other servers. What already runs here keeps running."
						control={
							<Switch
								id="host-deploys"
								checked={roles.deploy}
								disabled={!data || save.isPending}
								onCheckedChange={(deploy) => set({ deploy })}
							/>
						}
					/>
					<BuildsConcurrency
						label="Builds at once"
						description="How many deployments may build here at the same time."
					/>
				</div>
				<div className="flex flex-col justify-center gap-3 py-3">
					<Meter label="Disk" value={data?.pressure?.diskPercent} />
					<Meter label="Memory" value={data?.pressure?.memPercent} />
					<Meter label="Load per core" value={load} />
					<p className="text-[13px] text-muted-foreground">
						Builds on any server wait while its disk or memory is at 95% or
						more, and start on their own once there's room.
					</p>
				</div>
			</div>
		</Tile>
	);
};
