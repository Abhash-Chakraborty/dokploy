import {
	ArrowRightLeft,
	CircleCheck,
	CircleDashed,
	CircleX,
	Copy,
	Link2,
	Loader2,
	Plus,
	Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState, Tile } from "~/components/shared/layout";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { api } from "~/utils/api";

type Engine = "postgres" | "mysql" | "mariadb" | "mongo" | "redis";

const LOCAL = "dokploy";

const seconds = (ms?: number | null) =>
	ms === null || ms === undefined
		? "-"
		: ms < 1000
			? `${ms} ms`
			: ms < 120_000
				? `${(ms / 1000).toFixed(1)} s`
				: `${Math.round(ms / 60_000)} min`;

function useServerOptions(currentServerId: string | null) {
	const { data: servers } = api.server.withSSHKey.useQuery();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	return useMemo(() => {
		const options = (servers ?? []).map((server) => ({
			value: server.serverId,
			label: server.name,
		}));
		if (!isCloud) options.unshift({ value: LOCAL, label: "Dokploy server" });
		return options.filter(
			(option) => option.value !== (currentServerId ?? LOCAL),
		);
	}, [servers, isCloud, currentServerId]);
}

function StepIcon({ status }: { status: string }) {
	if (status === "done")
		return <CircleCheck className="size-4 text-emerald-500" aria-hidden />;
	if (status === "failed")
		return <CircleX className="size-4 text-destructive" aria-hidden />;
	if (status === "running")
		return (
			<Loader2
				className="size-4 animate-spin text-muted-foreground"
				aria-hidden
			/>
		);
	return (
		<CircleDashed className="size-4 text-muted-foreground/60" aria-hidden />
	);
}

function MoveTile({
	engine,
	databaseId,
	serverId,
	name,
}: {
	engine: Engine;
	databaseId: string;
	serverId: string | null;
	name: string;
}) {
	const utils = api.useUtils();
	const options = useServerOptions(serverId);
	const [target, setTarget] = useState<string>("");
	const targetServerId = target === LOCAL ? null : target;
	const preview = api.scale.movePreview.useQuery(
		{ engine, databaseId, targetServerId },
		{ enabled: !!target, retry: false },
	);
	const status = api.scale.moveStatus.useQuery(
		{ databaseId },
		{
			refetchInterval: (query) =>
				query.state.data?.status === "running" ? 2000 : false,
		},
	);
	const move = api.scale.move.useMutation({
		onSuccess: async () => {
			toast.success("Move started");
			await utils.scale.moveStatus.invalidate({ databaseId });
		},
		onError: (error) => toast.error(error.message),
	});
	const run = status.data;
	const running = run?.status === "running";
	const targetLabel = options.find((option) => option.value === target)?.label;

	return (
		<Tile
			span={7}
			title="Move to another server"
			description={
				engine === "postgres"
					? "Postgres is copied while it keeps running, then writes freeze for the final copy only."
					: "The database stops while its volume is copied, then starts on the new server."
			}
			footer={
				<>
					<Select value={target} onValueChange={setTarget} disabled={running}>
						<SelectTrigger className="w-56" aria-label="Server to move to">
							<SelectValue placeholder="Pick a server" />
						</SelectTrigger>
						<SelectContent>
							{options.map((option) => (
								<SelectItem key={option.value} value={option.value}>
									{option.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<DialogAction
						title={`Move ${name} to ${targetLabel ?? "the new server"}?`}
						type="default"
						description={
							preview.data?.method === "dump-freeze"
								? `Dokploy starts a copy on ${targetLabel}, copies every database while ${name} keeps running, then makes it read-only and closes its connections for a final copy (expected: ${preview.data.downtime.toLowerCase()}). Then it switches over and removes the old service. The old volume stays on the old server.`
								: `${name} stops, its volumes are copied to ${targetLabel}, and it starts there. It is unavailable for the whole copy. The old volume stays on the old server.`
						}
						onClick={() => move.mutate({ engine, databaseId, targetServerId })}
					>
						<Button
							size="sm"
							disabled={
								!target || running || preview.isFetching || !!preview.error
							}
							isLoading={move.isPending}
						>
							<ArrowRightLeft className="size-4" />
							Move
						</Button>
					</DialogAction>
				</>
			}
		>
			{target && preview.isFetching ? (
				<p className="flex items-center gap-2 text-[13px] text-muted-foreground">
					<Loader2 className="size-3.5 animate-spin" aria-hidden />
					Checking both servers
				</p>
			) : preview.error ? (
				<p className="text-[13px] text-destructive">{preview.error.message}</p>
			) : preview.data ? (
				<div className="flex flex-col gap-2">
					<div className="flex flex-wrap items-center gap-2 text-[13px]">
						<Badge variant="secondary">
							{preview.data.method === "dump-freeze"
								? "Copy, then short freeze"
								: "Stop, copy, start"}
						</Badge>
						<span className="text-muted-foreground">
							Expected downtime: {preview.data.downtime}
						</span>
					</div>
					<ol className="flex flex-col gap-1.5 text-[13px] text-muted-foreground">
						{preview.data.steps.map((step, index) => (
							<li key={step} className="flex gap-2">
								<span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted font-mono text-[11px] text-foreground tabular-nums">
									{index + 1}
								</span>
								{step}
							</li>
						))}
					</ol>
					{preview.data.warnings.map((warning) => (
						<p
							key={warning}
							className="text-[13px] text-amber-600 dark:text-amber-400"
						>
							{warning}
						</p>
					))}
				</div>
			) : !run ? (
				<p className="text-[13px] text-muted-foreground">
					Pick a server to see how the move would go and how long the database
					would be unavailable.
				</p>
			) : null}
			{run && (
				<div className="flex flex-col gap-2 rounded-lg border border-border/60 p-3">
					<div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
						<span className="font-medium">
							{run.status === "running"
								? "Moving"
								: run.status === "done"
									? "Last move finished"
									: "Last move failed"}
						</span>
						{run.downtimeMs !== null && (
							<span className="text-muted-foreground tabular-nums">
								Measured downtime {seconds(run.downtimeMs)}
							</span>
						)}
					</div>
					<ul className="flex flex-col gap-1.5">
						{run.steps.map((step) => (
							<li
								key={step.label}
								className="flex items-start gap-2 text-[13px]"
							>
								<StepIcon status={step.status} />
								<span className="min-w-0 flex-1">
									{step.label}
									{step.message && (
										<span className="block text-xs text-destructive">
											{step.message}
										</span>
									)}
								</span>
								<span className="shrink-0 text-xs text-muted-foreground tabular-nums">
									{step.ms !== undefined ? seconds(step.ms) : ""}
								</span>
							</li>
						))}
					</ul>
					{run.error && <p className="text-xs text-destructive">{run.error}</p>}
				</div>
			)}
		</Tile>
	);
}

function FollowTile({
	engine,
	databaseId,
}: {
	engine: Engine;
	databaseId: string;
}) {
	const { data, isPending } = api.scale.followPlan.useQuery({
		engine,
		databaseId,
	});
	const [picked, setPicked] = useState<Set<string>>(new Set());
	const apply = api.scale.followApply.useMutation({
		onSuccess: (result) => {
			toast.success(
				`Redeploying ${result.redeploying.length} service${result.redeploying.length === 1 ? "" : "s"}`,
			);
			setPicked(new Set());
		},
		onError: (error) => toast.error(error.message),
	});
	const changes = data ?? [];
	const chosen = changes.filter((change) =>
		picked.has(`${change.serviceType}:${change.serviceId}`),
	);

	return (
		<Tile
			span={5}
			title="Apps that use it"
			description="Services whose env names this database's address. After a move, update them and redeploy."
			footer={
				changes.length > 0 && (
					<DialogAction
						title={`Update and redeploy ${chosen.length} service${chosen.length === 1 ? "" : "s"}?`}
						type="default"
						description={`Dokploy rewrites the database address in their env (${chosen
							.map((change) => `${change.name}: ${change.to}`)
							.join("; ")}) and redeploys them one at a time. Each restarts.`}
						onClick={() =>
							apply.mutate({
								engine,
								databaseId,
								services: chosen.map((change) => ({
									serviceType: change.serviceType,
									serviceId: change.serviceId,
								})),
							})
						}
					>
						<Button
							size="sm"
							disabled={chosen.length === 0}
							isLoading={apply.isPending}
						>
							Update and redeploy
						</Button>
					</DialogAction>
				)
			}
		>
			{isPending ? (
				<div className="flex flex-col gap-2">
					<div className="t-skeleton h-9 rounded-lg bg-muted" />
					<div className="t-skeleton h-9 rounded-lg bg-muted opacity-70" />
				</div>
			) : changes.length === 0 ? (
				<EmptyState
					icon={Link2}
					title="No service names this database"
					description="Apps that connect through its internal host show up here, with the address they'd switch to."
					className="border-0 p-0"
				/>
			) : (
				<ul className="flex flex-col gap-2">
					{changes.map((change) => {
						const key = `${change.serviceType}:${change.serviceId}`;
						return (
							<li
								key={key}
								className="flex items-start gap-3 rounded-lg border border-border/60 px-3 py-2"
							>
								<Checkbox
									checked={picked.has(key)}
									disabled={change.to === null}
									aria-label={`Update ${change.name}`}
									onCheckedChange={(checked) => {
										const next = new Set(picked);
										if (checked) next.add(key);
										else next.delete(key);
										setPicked(next);
									}}
									className="mt-0.5"
								/>
								<div className="flex min-w-0 flex-1 flex-col gap-0.5 text-[13px]">
									<span className="font-medium">{change.name}</span>
									<span className="truncate font-mono text-xs text-muted-foreground">
										{change.keys.join(", ")}: {change.to ?? "not reachable"}
									</span>
									<span className="text-xs text-muted-foreground">
										{change.note}
									</span>
								</div>
							</li>
						);
					})}
				</ul>
			)}
		</Tile>
	);
}

function ReplicasTile({
	engine,
	databaseId,
	serverId,
	name,
}: {
	engine: "postgres" | "redis";
	databaseId: string;
	serverId: string | null;
	name: string;
}) {
	const utils = api.useUtils();
	const allServers = useServerOptions(null);
	const [target, setTarget] = useState("");
	const { data, isPending } = api.scale.replicas.useQuery(
		{ engine, primaryId: databaseId },
		{ refetchInterval: 15_000 },
	);
	const done = (message: string) => async () => {
		toast.success(message);
		await utils.scale.replicas.invalidate({ engine, primaryId: databaseId });
	};
	const create = api.scale.createReplica.useMutation({
		onSuccess: done("Replica starting"),
		onError: (error) => toast.error(error.message),
	});
	const promote = api.scale.promoteReplica.useMutation({
		onSuccess: done("Replica promoted"),
		onError: (error) => toast.error(error.message),
	});
	const remove = api.scale.removeReplica.useMutation({
		onSuccess: done("Replica removed"),
		onError: (error) => toast.error(error.message),
	});
	const targetLabel = allServers.find(
		(option) => option.value === target,
	)?.label;
	const sameServer = (target === LOCAL ? null : target) === serverId;

	return (
		<Tile
			span={12}
			title="Read replicas"
			description={`A copy that follows ${name} and serves reads. If the primary fails, promote one and point apps at it. Promotion is never automatic.`}
			footer={
				<>
					<Select value={target} onValueChange={setTarget}>
						<SelectTrigger className="w-56" aria-label="Server for the replica">
							<SelectValue placeholder="Pick a server" />
						</SelectTrigger>
						<SelectContent>
							{allServers.map((option) => (
								<SelectItem key={option.value} value={option.value}>
									{option.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<DialogAction
						title={`Add a replica on ${targetLabel}?`}
						type="default"
						description={
							engine === "postgres"
								? `Dokploy allows replication connections on ${name}, then starts a new Postgres service on ${targetLabel} that copies it with pg_basebackup and keeps streaming. ${sameServer ? "" : "It connects through the database's external port."}`
								: `Dokploy starts a Redis service on ${targetLabel} that follows ${name} with REPLICAOF. ${sameServer ? "" : "It connects through the database's external port."}`
						}
						onClick={() =>
							create.mutate({
								engine,
								primaryId: databaseId,
								serverId: target === LOCAL ? null : target,
							})
						}
					>
						<Button
							size="sm"
							variant="outline"
							disabled={!target}
							isLoading={create.isPending}
						>
							<Plus className="size-4" />
							Add replica
						</Button>
					</DialogAction>
				</>
			}
		>
			{isPending ? (
				<div className="flex flex-col gap-2">
					<div className="t-skeleton h-12 rounded-lg bg-muted" />
				</div>
			) : !data || data.length === 0 ? (
				<EmptyState
					icon={Copy}
					title="No replicas"
					description="Put one on another server so a copy survives if this server goes down."
					hints={[
						engine === "postgres"
							? "Give the database an external port if the replica runs on another server."
							: "Give Redis an external port if the replica runs on another server.",
						"Pick the server below and add the replica.",
						"Watch its lag here. Promote it only when the primary is gone.",
					]}
				/>
			) : (
				<ul className="flex flex-col gap-2">
					{data.map((replica) => (
						<li
							key={replica.id}
							className="flex flex-wrap items-center gap-3 rounded-lg border border-border/60 px-3 py-2.5 text-[13px]"
						>
							<span className="flex min-w-0 flex-1 flex-col">
								<span className="truncate font-mono text-xs">
									{replica.appName}
								</span>
								<span className="text-xs text-muted-foreground">
									{replica.serverName} · {replica.health.detail}
								</span>
							</span>
							<Badge
								variant={
									replica.health.state === "streaming"
										? "secondary"
										: replica.health.state === "broken" ||
												replica.health.state === "unreachable"
											? "destructive"
											: "outline"
								}
							>
								{replica.health.state === "streaming"
									? `Lag ${replica.health.lagSeconds ?? 0} s`
									: replica.health.state === "promoted"
										? "Promoted"
										: replica.health.state === "starting"
											? "Copying"
											: replica.health.state === "broken"
												? "Not following"
												: "Not running"}
							</Badge>
							{replica.status !== "promoted" && (
								<DialogAction
									title="Promote this replica?"
									description={`It stops following ${name} for good and starts accepting writes. ${name} keeps running, and apps keep using it until you point them at the replica. Do this when ${name} is gone, or you'll have two databases drifting apart.`}
									onClick={() => promote.mutate({ replicaId: replica.id })}
								>
									<Button
										size="sm"
										variant="outline"
										isLoading={promote.isPending}
									>
										Promote
									</Button>
								</DialogAction>
							)}
							<DialogAction
								title="Remove this replica?"
								description={`Dokploy removes the ${replica.appName} service on ${replica.serverName}. Its volume ${replica.volumeName} stays on that server.`}
								onClick={() => remove.mutate({ replicaId: replica.id })}
							>
								<Button
									size="icon"
									variant="ghost"
									aria-label={`Remove ${replica.appName}`}
									isLoading={remove.isPending}
								>
									<Trash2 className="size-4" />
								</Button>
							</DialogAction>
						</li>
					))}
				</ul>
			)}
		</Tile>
	);
}

export function DatabaseScaleTab({
	engine,
	databaseId,
	serverId,
	name,
}: {
	engine: Engine;
	databaseId: string;
	serverId: string | null | undefined;
	name: string | undefined;
}) {
	if (name === undefined) {
		return (
			<Bento>
				<TileSkeleton span={7} lines={4} />
				<TileSkeleton span={5} lines={3} />
			</Bento>
		);
	}
	return (
		<div className="flex flex-col gap-4">
			<Bento>
				<MoveTile
					engine={engine}
					databaseId={databaseId}
					serverId={serverId ?? null}
					name={name}
				/>
				<FollowTile engine={engine} databaseId={databaseId} />
				{(engine === "postgres" || engine === "redis") && (
					<ReplicasTile
						engine={engine}
						databaseId={databaseId}
						serverId={serverId ?? null}
						name={name}
					/>
				)}
			</Bento>
			<p className="text-[13px] text-muted-foreground">
				A database runs on one server at a time. Dokploy doesn't shard it across
				servers or fail over by itself.
			</p>
		</div>
	);
}
