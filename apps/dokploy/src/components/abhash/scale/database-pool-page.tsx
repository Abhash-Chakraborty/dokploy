import { Link } from "@tanstack/react-router";
import {
	Database,
	HardDrive,
	MemoryStick,
	RotateCcw,
	Server,
} from "lucide-react";
import { toast } from "sonner";
import { Bento, EmptyState, StatTile, Tile } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ScrollList } from "~/components/shared/scroll-list";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Progress } from "~/components/ui/progress";
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

const GB = 1024 ** 3;

const gb = (bytes: number | null | undefined) =>
	bytes === null || bytes === undefined
		? "Not measured"
		: bytes >= 10 * GB
			? `${Math.round(bytes / GB)} GB`
			: `${(bytes / GB).toFixed(1)} GB`;

const usedPercent = (free?: number | null, total?: number | null) =>
	free == null || !total ? null : Math.round(((total - free) / total) * 100);

const ENGINE_LABEL: Record<string, string> = {
	postgres: "Postgres",
	mysql: "MySQL",
	mariadb: "MariaDB",
	mongo: "Mongo",
	redis: "Redis",
	libsql: "libSQL",
};

function Meter({
	icon: Icon,
	label,
	free,
	total,
}: {
	icon: typeof HardDrive;
	label: string;
	free?: number | null;
	total?: number | null;
}) {
	const used = usedPercent(free, total);
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<div className="flex items-center justify-between gap-2 text-[13px]">
				<span className="flex items-center gap-1.5 text-muted-foreground">
					<Icon className="size-3.5" aria-hidden />
					{label}
				</span>
				<span className="tabular-nums">
					{free == null ? "Not measured" : `${gb(free)} free`}
				</span>
			</div>
			<Progress
				value={used ?? 0}
				className="h-1.5"
				aria-label={`${label} used`}
			/>
		</div>
	);
}

export function DatabasePoolPage() {
	const utils = api.useUtils();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const { data: auth } = api.user.get.useQuery();
	const isAdmin = auth?.role === "owner" || auth?.role === "admin";
	const { data, isPending } = api.scale.pool.useQuery({ fresh: false });
	const measure = api.scale.pool.useQuery(
		{ fresh: true },
		{ enabled: false, retry: false },
	);
	const setPool = api.scale.setPool.useMutation({
		onSuccess: async (_, input) => {
			toast.success(
				input.inPool ? "Added to the database pool" : "Taken out of the pool",
			);
			await utils.scale.pool.invalidate();
		},
		onError: (error) => toast.error(error.message),
	});

	const view = measure.data ?? data;
	const servers = view?.servers ?? [];
	const pool = servers.filter((row) => row.inPool);
	const databases = servers.reduce((sum, row) => sum + row.databases, 0);
	const poolFree = pool.reduce((sum, row) => sum + (row.diskFreeBytes ?? 0), 0);
	const connections = servers.reduce(
		(sum, row) =>
			sum +
			Object.values(row.probe?.connections ?? {}).reduce((a, b) => a + b, 0),
		0,
	);
	const loading = (value: React.ReactNode) =>
		isPending ? <Skeleton className="my-1.5 h-5 w-12" /> : value;

	return (
		<PageContainer>
			<PageHeader
				title="Database pool"
				description="Servers marked here take new databases. Each new one goes to the member with the most free disk and memory."
				actions={
					<Button
						variant="ghost"
						size="sm"
						isLoading={measure.isFetching}
						onClick={async () => {
							const result = await measure.refetch();
							if (result.error) toast.error(result.error.message);
							else await utils.scale.pool.invalidate({ fresh: false });
						}}
					>
						<RotateCcw className="size-4" />
						Measure now
					</Button>
				}
			/>
			<Bento>
				<StatTile
					label="In the pool"
					value={loading(
						<>
							{pool.length}
							<span className="text-muted-foreground">
								{" / "}
								{servers.length}
							</span>
						</>,
					)}
					hint="Remote servers that take databases"
				/>
				<StatTile
					label="Next database lands on"
					value={loading(
						<span className="truncate text-xl">
							{view?.next?.name ?? "No pool"}
						</span>,
					)}
					hint={
						view?.next?.reason ??
						"Settings > Defaults decides while the pool is empty"
					}
				/>
				<StatTile
					label="Databases"
					value={loading(databases)}
					hint="On remote servers"
				/>
				<StatTile
					label="Free disk in the pool"
					value={loading(pool.length ? gb(poolFree) : "None")}
					hint={
						connections > 0
							? `${connections} open Postgres connection${connections === 1 ? "" : "s"}`
							: "From the last measurement"
					}
				/>
			</Bento>
			{isPending ? (
				<Bento>
					<TileSkeleton span={6} lines={4} />
					<TileSkeleton span={6} lines={4} />
				</Bento>
			) : servers.length === 0 ? (
				<EmptyState
					icon={Server}
					title="No remote servers yet"
					description="The pool holds remote servers. Add one, then mark it as a database server here."
					hints={[
						"Add the machine under Servers.",
						"Come back and turn on Database server for it.",
						"New databases now land on it, or on the pool member with the most room.",
					]}
					action={
						<Button asChild size="sm" variant="outline">
							<Link to="/dashboard/servers">Open servers</Link>
						</Button>
					}
				/>
			) : (
				<Bento>
					{servers.map((row) => (
						<Tile
							key={row.serverId}
							span={6}
							title={
								<span className="flex items-center gap-2">
									<Server
										className="size-4 text-muted-foreground"
										aria-hidden
									/>
									{row.name}
									{row.inPool && (
										<Badge variant="secondary">Database server</Badge>
									)}
									{!row.active && <Badge variant="outline">Off</Badge>}
								</span>
							}
							description={
								row.probe?.error
									? `Last measurement failed: ${row.probe.error.split("\n")[0]}`
									: row.probe?.at
										? `Measured ${new Date(row.probe.at).toLocaleString()}`
										: "Not measured yet. Use Measure now."
							}
							actions={
								isAdmin && (
									<div className="flex items-center gap-2 text-[13px]">
										<Switch
											checked={row.inPool}
											disabled={setPool.isPending || !row.active}
											aria-label={`Use ${row.name} for new databases`}
											onCheckedChange={(checked) =>
												setPool.mutate({
													serverId: row.serverId,
													inPool: checked,
												})
											}
										/>
										Database server
									</div>
								)
							}
						>
							<div className="grid gap-3 sm:grid-cols-2">
								<Meter
									icon={HardDrive}
									label="Disk"
									free={row.diskFreeBytes}
									total={row.diskTotalBytes}
								/>
								<Meter
									icon={MemoryStick}
									label="Memory"
									free={row.memoryFreeBytes}
									total={row.memoryTotalBytes}
								/>
							</div>
							{row.databaseList.length === 0 ? (
								<p className="text-[13px] text-muted-foreground">
									No databases on this server.
								</p>
							) : (
								<ScrollList
									maxHeight="18rem"
									label={`Databases on ${row.name}`}
									className="rounded-lg border border-border/60"
								>
									<ul className="flex flex-col divide-y divide-border/60">
										{row.databaseList.map((db) => (
											<li
												key={db.id}
												className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]"
											>
												<span className="flex min-w-0 items-center gap-2">
													<Database
														className="size-3.5 shrink-0 text-muted-foreground"
														aria-hidden
													/>
													<span className="truncate">{db.name}</span>
													<span className="truncate text-muted-foreground">
														{db.projectName}
													</span>
												</span>
												<span className="shrink-0 text-muted-foreground">
													{ENGINE_LABEL[db.type] ?? db.type}
												</span>
											</li>
										))}
									</ul>
								</ScrollList>
							)}
							{row.probe && Object.keys(row.probe.connections).length > 0 && (
								<p className="text-xs text-muted-foreground">
									Postgres connections:{" "}
									{Object.entries(row.probe.connections)
										.map(([name, count]) => `${name} ${count}`)
										.join(", ")}
								</p>
							)}
						</Tile>
					))}
				</Bento>
			)}
			<p className="text-[13px] text-muted-foreground">
				Each database runs on one server. Dokploy doesn't split a database
				across servers, and it doesn't fail over on its own: a replica takes
				over only when you promote it.{" "}
				{permissions?.service.create
					? "Move or replicate a database from its Scale tab."
					: null}
			</p>
		</PageContainer>
	);
}
