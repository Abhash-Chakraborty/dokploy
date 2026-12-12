import { Activity, CircleCheck, CircleMinus, Network } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState, StatTile, Tile } from "~/components/shared/layout";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

type Draft = {
	enabled: boolean;
	minReplicas: number;
	maxReplicas: number;
	cpuTarget: string;
	memoryTarget: string;
	cooldownSeconds: number;
};

const DEFAULTS: Draft = {
	enabled: false,
	minReplicas: 1,
	maxReplicas: 3,
	cpuTarget: "70",
	memoryTarget: "",
	cooldownSeconds: 300,
};

const numberOrNull = (value: string) => {
	const n = Number.parseInt(value, 10);
	return Number.isFinite(n) ? n : null;
};

function Field({
	id,
	label,
	hint,
	children,
}: {
	id: string;
	label: string;
	hint?: string;
	children: React.ReactNode;
}) {
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<Label htmlFor={id} className="text-[13px]">
				{label}
			</Label>
			{children}
			{hint && <span className="text-xs text-muted-foreground">{hint}</span>}
		</div>
	);
}

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
	return (
		<li className="flex items-start gap-2 text-[13px]">
			{ok ? (
				<CircleCheck
					className="mt-0.5 size-4 shrink-0 text-emerald-500"
					aria-hidden
				/>
			) : (
				<CircleMinus
					className="mt-0.5 size-4 shrink-0 text-muted-foreground"
					aria-hidden
				/>
			)}
			<span className={ok ? "" : "text-muted-foreground"}>{children}</span>
		</li>
	);
}

export function AppScaleTab({ applicationId }: { applicationId: string }) {
	const utils = api.useUtils();
	const { data, isPending } = api.scale.autoscale.useQuery(
		{ applicationId },
		{ refetchInterval: 30_000 },
	);
	const { data: jobsOn } = api.abhashJobs.status.useQuery(undefined, {
		retry: false,
	});
	const [draft, setDraft] = useState<Draft>(DEFAULTS);
	const [manual, setManual] = useState("");
	const settings = data?.settings;
	useEffect(() => {
		if (!settings) return;
		setDraft({
			enabled: settings.enabled,
			minReplicas: settings.minReplicas,
			maxReplicas: settings.maxReplicas,
			cpuTarget: settings.cpuTarget?.toString() ?? "",
			memoryTarget: settings.memoryTarget?.toString() ?? "",
			cooldownSeconds: settings.cooldownSeconds,
		});
	}, [settings]);

	const save = api.scale.saveAutoscale.useMutation({
		onSuccess: async () => {
			toast.success("Autoscaling saved");
			await utils.scale.autoscale.invalidate({ applicationId });
		},
		onError: (error) => toast.error(error.message),
	});
	const scaleNow = api.scale.scaleNow.useMutation({
		onSuccess: async () => {
			toast.success("Scaling");
			setManual("");
			await utils.scale.autoscale.invalidate({ applicationId });
			await utils.application.one.invalidate({ applicationId });
		},
		onError: (error) => toast.error(error.message),
	});

	if (isPending) {
		return (
			<Bento>
				<TileSkeleton span={7} lines={5} />
				<TileSkeleton span={5} lines={4} />
			</Bento>
		);
	}

	const spread = data?.spread;
	const decisions = settings?.decisions ?? [];
	const manualReplicas = numberOrNull(manual);
	const jobsEnabled = jobsOn?.enabled ?? true;

	return (
		<div className="flex flex-col gap-4">
			<Bento>
				<StatTile
					label="Replicas now"
					value={spread?.replicas ?? "-"}
					hint={
						spread?.global
							? "Global mode: one per node"
							: "Desired count in Swarm"
					}
				/>
				<StatTile
					label="Autoscaling"
					value={settings?.enabled ? "On" : "Off"}
					hint={
						settings?.enabled
							? `${settings.minReplicas} to ${settings.maxReplicas} replicas`
							: "Replicas stay where you set them"
					}
				/>
				<StatTile
					label="Nodes ready"
					value={spread ? spread.readyNodes : "-"}
					hint={
						spread
							? `of ${spread.nodes.length} in this cluster`
							: "Swarm not reachable"
					}
				/>
				<StatTile
					label="Last change"
					value={
						settings?.lastScaledAt
							? new Date(settings.lastScaledAt).toLocaleTimeString()
							: "Never"
					}
					hint={decisions[0]?.reason ?? "No decisions yet"}
				/>
				<Tile
					span={7}
					title="Scale on load"
					description="Every minute Dokploy averages CPU and memory over the app's replicas and adds or removes one when they pass the target."
					actions={
						<div className="flex items-center gap-2 text-[13px]">
							<Switch
								checked={draft.enabled}
								aria-label="Scale this app on load"
								onCheckedChange={(enabled) => setDraft({ ...draft, enabled })}
							/>
							On
						</div>
					}
					footer={
						<Button
							size="sm"
							isLoading={save.isPending}
							onClick={() =>
								save.mutate({
									applicationId,
									enabled: draft.enabled,
									minReplicas: draft.minReplicas,
									maxReplicas: draft.maxReplicas,
									cpuTarget: numberOrNull(draft.cpuTarget),
									memoryTarget: numberOrNull(draft.memoryTarget),
									cooldownSeconds: draft.cooldownSeconds,
								})
							}
						>
							Save
						</Button>
					}
				>
					<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
						<Field id="as-min" label="Minimum replicas">
							<Input
								id="as-min"
								type="number"
								min={1}
								max={50}
								value={draft.minReplicas}
								onChange={(event) =>
									setDraft({
										...draft,
										minReplicas: Number(event.target.value),
									})
								}
							/>
						</Field>
						<Field id="as-max" label="Maximum replicas">
							<Input
								id="as-max"
								type="number"
								min={1}
								max={50}
								value={draft.maxReplicas}
								onChange={(event) =>
									setDraft({
										...draft,
										maxReplicas: Number(event.target.value),
									})
								}
							/>
						</Field>
						<Field
							id="as-cool"
							label="Cool-down (seconds)"
							hint="Wait between two changes"
						>
							<Input
								id="as-cool"
								type="number"
								min={60}
								max={3600}
								value={draft.cooldownSeconds}
								onChange={(event) =>
									setDraft({
										...draft,
										cooldownSeconds: Number(event.target.value),
									})
								}
							/>
						</Field>
						<Field
							id="as-cpu"
							label="CPU target (%)"
							hint="Of one core, per replica. Empty to ignore."
						>
							<Input
								id="as-cpu"
								type="number"
								min={5}
								max={800}
								value={draft.cpuTarget}
								onChange={(event) =>
									setDraft({ ...draft, cpuTarget: event.target.value })
								}
							/>
						</Field>
						<Field
							id="as-mem"
							label="Memory target (%)"
							hint="Of the memory limit. Empty to ignore."
						>
							<Input
								id="as-mem"
								type="number"
								min={5}
								max={100}
								value={draft.memoryTarget}
								onChange={(event) =>
									setDraft({ ...draft, memoryTarget: event.target.value })
								}
							/>
						</Field>
					</div>
					<p className="text-xs text-muted-foreground">
						It scales down only when load falls under 60% of the target, so it
						doesn't flap.
						{!jobsEnabled &&
							" Background jobs are off, so nothing is evaluated until you turn them on under Settings > Jobs."}
					</p>
				</Tile>
				<Tile
					span={5}
					title="Recent decisions"
					description="What the autoscaler saw and did."
					footer={
						<>
							<Input
								type="number"
								min={1}
								max={50}
								placeholder="Replicas"
								aria-label="Replica count"
								className="w-28"
								value={manual}
								onChange={(event) => setManual(event.target.value)}
							/>
							<DialogAction
								title={`Scale to ${manualReplicas} replica${manualReplicas === 1 ? "" : "s"}?`}
								type="default"
								description={`Swarm rolls the app to ${manualReplicas} replicas now${
									spread &&
									manualReplicas !== null &&
									manualReplicas < spread.replicas
										? `, stopping ${spread.replicas - manualReplicas} container${spread.replicas - manualReplicas === 1 ? "" : "s"}`
										: ""
								}. The next deploy keeps this count.${settings?.enabled ? " Autoscaling may change it again within its limits." : ""}`}
								onClick={() =>
									manualReplicas !== null &&
									scaleNow.mutate({ applicationId, replicas: manualReplicas })
								}
							>
								<Button
									size="sm"
									variant="outline"
									disabled={
										manualReplicas === null ||
										manualReplicas < 1 ||
										!!spread?.global
									}
									isLoading={scaleNow.isPending}
								>
									Scale now
								</Button>
							</DialogAction>
						</>
					}
				>
					{decisions.length === 0 ? (
						<EmptyState
							icon={Activity}
							title="Nothing decided yet"
							description="Turn autoscaling on and decisions appear here each time the load crosses a target."
							className="border-0 p-0"
						/>
					) : (
						<ul className="flex flex-col gap-1.5">
							{decisions.slice(0, 8).map((decision) => (
								<li
									key={decision.at}
									className="flex items-start justify-between gap-3 text-[13px]"
								>
									<span className="min-w-0">
										<Badge
											variant={
												decision.action === "hold" ? "outline" : "secondary"
											}
											className="mr-2"
										>
											{decision.action === "up"
												? `Up to ${decision.to}`
												: decision.action === "down"
													? `Down to ${decision.to}`
													: "Hold"}
										</Badge>
										<span className="text-muted-foreground">
											{decision.reason}
										</span>
									</span>
									<span className="shrink-0 text-xs text-muted-foreground tabular-nums">
										{new Date(decision.at).toLocaleTimeString()}
									</span>
								</li>
							))}
						</ul>
					)}
				</Tile>
				<Tile
					span={12}
					title={
						<span className="flex items-center gap-2">
							<Network className="size-4 text-muted-foreground" aria-hidden />
							Across servers
						</span>
					}
					description="Replicas spread over the nodes of the app's Swarm, and Swarm's routing mesh shares requests between them."
				>
					{!spread ? (
						<p className="text-[13px] text-muted-foreground">
							Dokploy couldn't read this app's Swarm.
						</p>
					) : (
						<div className="grid gap-4 md:grid-cols-2">
							<ul className="flex flex-col gap-2">
								<Check ok={spread.readyNodes > 1}>
									{spread.readyNodes > 1
										? `${spread.readyNodes} nodes can run replicas`
										: "One node only. Join more servers to this cluster (Settings > Cluster) to spread out."}
								</Check>
								<Check ok={spread.spreadPreference || spread.global}>
									{spread.global
										? "Global mode runs one replica on every node"
										: spread.spreadPreference
											? "Placement asks Swarm to spread replicas over nodes"
											: "No spread preference. Turn on high availability in Advanced, or add one under Cluster settings."}
								</Check>
								<Check ok={spread.healthCheck}>
									{spread.healthCheck
										? "A health check takes a bad replica out of rotation"
										: "No health check: a hung replica keeps getting requests. Add one under Cluster settings."}
								</Check>
								<Check ok={spread.edgeForwarded}>
									{spread.edgeForwarded
										? "The main Traefik forwards this server's domains over the mesh"
										: "Domains are served by this server's own Traefik"}
								</Check>
							</ul>
							<ul className="flex flex-col gap-1.5">
								{spread.nodes.map((node) => (
									<li
										key={node.hostname}
										className="flex items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-2 text-[13px]"
									>
										<span className="truncate">{node.hostname}</span>
										<span className="flex shrink-0 items-center gap-1.5">
											{node.manager && <Badge variant="outline">Manager</Badge>}
											<Badge
												variant={
													node.status === "Ready" &&
													node.availability === "Active"
														? "secondary"
														: "outline"
												}
											>
												{node.status === "Ready" &&
												node.availability === "Active"
													? "Ready"
													: `${node.status} · ${node.availability}`}
											</Badge>
										</span>
									</li>
								))}
							</ul>
						</div>
					)}
					<p className="text-xs text-muted-foreground">
						Separate servers that aren't in one Swarm don't share traffic: each
						runs its own copy. Load is measured on the app's server, so replicas
						on other nodes don't count toward the average yet.
					</p>
				</Tile>
			</Bento>
		</div>
	);
}
