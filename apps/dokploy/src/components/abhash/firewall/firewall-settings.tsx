import { Link } from "@tanstack/react-router";
import { AlertTriangle, Plus, Server, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { JobsOffBanner } from "~/components/abhash/jobs/jobs-off-banner";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	EmptyState,
	SectionHeader,
	StatTile,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { api, type RouterOutputs } from "~/utils/api";

type List = RouterOutputs["firewall"]["list"];
type ServerRow = List["servers"][number];
type Mode = "off" | "audit" | "enforce";

const fail = (error: Error) => toast.error(error.message);

const MODE_HELP: Record<Mode, string> = {
	off: "Dokploy does not touch this server's firewall.",
	audit: "Rules are worked out and shown, but never applied.",
	enforce: "Dokploy applies the rules, with an automatic rollback.",
};

const CHECK_LABEL: Record<string, string> = {
	passed: "Reachability check passed",
	"rolled-back": "Rolled back by the reachability check",
	"applied-anyway": "Applied anyway despite the reachability check",
	"not-checked": "Reachability not checked",
	audit: "Reachability checked",
};

/** The last reachability check: what broke, or what looks wrong. */
const LastCheck = ({ server }: { server: ServerRow }) => {
	const check = server.firewall?.lastCheck;
	if (!check) return null;
	const findings = [...check.regressions, ...check.warnings];
	const bad =
		check.outcome === "rolled-back" || check.outcome === "applied-anyway";
	return (
		<div className="space-y-1 text-[13px]">
			<p className={bad ? "text-destructive" : "text-muted-foreground"}>
				{CHECK_LABEL[check.outcome] ?? check.outcome} ·{" "}
				{new Date(check.checkedAt).toLocaleString()} · {check.probes.internal}{" "}
				internal, {check.probes.published} published probes
			</p>
			{findings.length > 0 && (
				<ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
					{findings.slice(0, 4).map((finding) => (
						<li
							key={`${finding.kind}-${finding.container}-${finding.port}-${finding.network ?? finding.address ?? ""}`}
						>
							{finding.message}
						</li>
					))}
					{findings.length > 4 && <li>and {findings.length - 4} more</li>}
				</ul>
			)}
		</div>
	);
};

const Plan = ({ server }: { server: ServerRow }) => {
	const [open, setOpen] = useState(false);
	const { data } = api.firewall.plan.useQuery(
		{ serverId: server.serverId },
		{ enabled: open },
	);
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button variant="outline" size="sm">
					Preview rules
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle>{server.name}</DialogTitle>
					<DialogDescription>
						What would be applied, and why. Automatic rules can be switched off.
					</DialogDescription>
				</DialogHeader>
				{data?.lockout && (
					<div className="flex items-center gap-2 rounded-md border border-destructive/40 p-3 text-sm text-destructive">
						<AlertTriangle className="size-4 shrink-0" />
						{data.lockout} — Dokploy refuses to apply this.
					</div>
				)}
				<ul className="max-h-72 divide-y overflow-auto text-sm divide-border/60">
					{data?.rules.map((rule) => (
						<li
							key={`${rule.origin}-${rule.port}-${rule.protocol}`}
							className="flex items-center gap-2 px-3 py-2"
						>
							<Badge
								variant={rule.action === "allow" ? "green" : "yellow"}
								className="uppercase"
							>
								{rule.action}
							</Badge>
							<code className="text-xs">
								{rule.protocol}/{rule.port}
							</code>
							<span className="text-xs text-muted-foreground">
								from {rule.from}
							</span>
							<span className="ml-auto text-xs text-muted-foreground">
								{rule.comment}
								{rule.chain === "docker" ? " · published port" : ""}
							</span>
							<Badge variant="outline">
								{rule.origin.startsWith("auto:") ? "automatic" : "yours"}
							</Badge>
						</li>
					))}
				</ul>
				{data && (
					<pre className="max-h-48 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap">
						{data.ufw.join("\n")}
					</pre>
				)}
			</DialogContent>
		</Dialog>
	);
};

type Network = { id: string; name: string; active: boolean };

/** How a rule's source reads in the list. */
const sourceLabel = (
	source: { kind: string; value?: string; providerId?: string },
	networks: Network[],
) => {
	if (source.kind === "cidr") return source.value ?? "";
	if (source.kind === "mesh") {
		if (!source.providerId) return "secure network";
		const network = networks.find((entry) => entry.id === source.providerId);
		return network ? network.name : "a removed network";
	}
	return source.kind;
};

const AddRule = ({
	servers,
	networks,
}: {
	servers: ServerRow[];
	networks: Network[];
}) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [serverId, setServerId] = useState(servers[0]?.serverId ?? "");
	const [chain, setChain] = useState<"input" | "docker">("input");
	const [action, setAction] = useState<"allow" | "deny" | "limit">("allow");
	const [protocol, setProtocol] = useState<"tcp" | "udp">("tcp");
	const [port, setPort] = useState("");
	// "network:<id>" picks one network; "mesh" means any of them.
	const [sourceKind, setSourceKind] = useState<string>("any");
	const activeNetworks = networks.filter((network) => network.active);
	const [cidr, setCidr] = useState("");
	const [comment, setComment] = useState("");
	const save = api.firewall.saveRule.useMutation();
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button>
					<Plus className="size-4" />
					Add rule
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Add a rule</DialogTitle>
					<DialogDescription>
						Your rules win where they overlap with the automatic ones.
					</DialogDescription>
				</DialogHeader>
				<div className="grid gap-3 sm:grid-cols-2">
					<div className="flex flex-col gap-1.5">
						<Label>Server</Label>
						<Select value={serverId} onValueChange={setServerId}>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{servers.map((server) => (
									<SelectItem key={server.serverId} value={server.serverId}>
										{server.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label>Applies to</Label>
						<Select
							value={chain}
							onValueChange={(value) => setChain(value as "input" | "docker")}
						>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="input">The server itself</SelectItem>
								<SelectItem value="docker">
									A published container port
								</SelectItem>
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label>Action</Label>
						<Select
							value={action}
							onValueChange={(value) =>
								setAction(value as "allow" | "deny" | "limit")
							}
						>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="allow">Allow</SelectItem>
								<SelectItem value="deny">Deny</SelectItem>
								<SelectItem value="limit">Allow, rate limited</SelectItem>
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label>Protocol</Label>
						<Select
							value={protocol}
							onValueChange={(value) => setProtocol(value as "tcp" | "udp")}
						>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="tcp">TCP</SelectItem>
								<SelectItem value="udp">UDP</SelectItem>
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label>Port or range</Label>
						<Input
							value={port}
							placeholder="5432 or 8000:8010"
							onChange={(event) => setPort(event.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label>From</Label>
						<Select value={sourceKind} onValueChange={setSourceKind}>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="any">Anywhere</SelectItem>
								<SelectItem value="mesh">
									{activeNetworks.length > 1
										? "Any secure network"
										: "The secure network"}
								</SelectItem>
								{activeNetworks.length > 1 &&
									activeNetworks.map((network) => (
										<SelectItem
											key={network.id}
											value={`network:${network.id}`}
										>
											{network.name} only
										</SelectItem>
									))}
								<SelectItem value="cidr">A specific range</SelectItem>
							</SelectContent>
						</Select>
					</div>
					{sourceKind === "cidr" && (
						<div className="flex flex-col gap-1.5">
							<Label>Range</Label>
							<Input
								value={cidr}
								placeholder="203.0.113.0/24"
								onChange={(event) => setCidr(event.target.value)}
							/>
						</div>
					)}
					<div className="flex flex-col gap-1.5">
						<Label>Note</Label>
						<Input
							value={comment}
							placeholder="Office access to Postgres"
							onChange={(event) => setComment(event.target.value)}
						/>
					</div>
				</div>
				<DialogFooter>
					<Button
						isLoading={save.isPending}
						onClick={async () => {
							await save
								.mutateAsync({
									serverId,
									policyId: null,
									chain,
									action,
									protocol,
									port,
									source:
										sourceKind === "cidr"
											? { kind: "cidr", value: cidr }
											: sourceKind.startsWith("network:")
												? {
														kind: "mesh",
														providerId: sourceKind.slice("network:".length),
													}
												: { kind: sourceKind as "any" | "mesh" },
									comment,
									priority: 100,
									enabled: true,
								})
								.then(async () => {
									toast.success("Rule saved — apply to put it in place");
									await utils.firewall.invalidate();
									setOpen(false);
									setPort("");
									setComment("");
								})
								.catch(fail);
						}}
					>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

export const FirewallSettings = () => {
	const utils = api.useUtils();
	const { data } = api.firewall.list.useQuery();
	const setMode = api.firewall.setMode.useMutation();
	const apply = api.firewall.applyNow.useMutation();
	const drift = api.firewall.drift.useMutation();
	const reachability = api.firewall.reachability.useMutation();
	const removeRule = api.firewall.removeRule.useMutation();
	const servers = data?.servers ?? [];
	const rules = data?.rules ?? [];
	const hasServers = servers.length > 0;
	const counts = { off: 0, audit: 0, enforce: 0, drifted: 0, blocked: 0 };
	for (const server of servers) {
		counts[(server.firewall?.mode ?? "off") as Mode] += 1;
		if (server.firewall?.driftedAt) counts.drifted += 1;
		if (server.firewall?.internalBlockedAt) counts.blocked += 1;
	}
	const applyServer = async (serverId: string, force = false) => {
		await apply
			.mutateAsync({ serverIds: [serverId], force })
			.then((result) =>
				toast.success(
					result.approvalId
						? "Waiting for approval"
						: "Applying — follow it in Activity",
				),
			)
			.catch(fail);
	};

	return (
		<PageContainer>
			<PageHeader
				title="Firewall"
				description="Rules derived per server, applied with an automatic rollback."
				actions={
					hasServers ? (
						<AddRule servers={servers} networks={data?.networks ?? []} />
					) : undefined
				}
			/>
			<JobsOffBanner feature="Firewall applies" />

			{data && !hasServers && (
				<EmptyState
					icon={Server}
					title="No servers yet"
					description="Add a server first, then choose how Dokploy manages its firewall."
					action={
						<Button size="sm" variant="outline" asChild>
							<Link to="/dashboard/servers">Go to servers</Link>
						</Button>
					}
				/>
			)}

			{!data && (
				<Bento>
					{[0, 1, 2, 3].map((stat) => (
						<TileSkeleton
							key={stat}
							span={3}
							lines={1}
							className="col-span-1"
						/>
					))}
					<TileSkeleton span={4} />
					<TileSkeleton span={4} />
					<TileSkeleton span={4} />
				</Bento>
			)}

			{hasServers && (
				<Bento>
					<StatTile
						label="Servers"
						value={servers.length}
						hint={`${counts.off} with the firewall off`}
					/>
					<StatTile
						label="Enforcing"
						value={counts.enforce}
						hint={`${counts.audit} in audit only`}
					/>
					<StatTile
						label="Drifted"
						value={counts.drifted}
						hint={
							counts.blocked
								? `${counts.blocked} blocking traffic between containers`
								: "No longer match what was applied"
						}
					/>
					<StatTile
						label="Your rules"
						value={rules.length}
						hint="On top of the automatic rules"
					/>
					<SectionHeader
						title="Servers"
						description="Off leaves the firewall alone, audit only shows the rules, enforce applies them."
						className="pt-2"
					/>
					{servers.map((server) => {
						const mode = (server.firewall?.mode ?? "off") as Mode;
						return (
							<Tile
								key={server.serverId}
								span={4}
								title={
									<span className="flex min-w-0 items-center gap-2">
										<span className="truncate">{server.name}</span>
										{server.firewall?.driftedAt && (
											<Badge variant="orange">drifted</Badge>
										)}
										{server.firewall?.internalBlockedAt && (
											<Badge variant="destructive">
												internal traffic blocked
											</Badge>
										)}
									</span>
								}
								description={MODE_HELP[mode]}
								actions={
									<Select
										value={mode}
										onValueChange={async (value) => {
											await setMode
												.mutateAsync({
													serverId: server.serverId,
													mode: value as Mode,
												})
												.then(async () => {
													await utils.firewall.list.invalidate();
												})
												.catch(fail);
										}}
									>
										<SelectTrigger
											className="w-28"
											size="sm"
											aria-label={`Firewall mode for ${server.name}`}
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="off">Off</SelectItem>
											<SelectItem value="audit">Audit</SelectItem>
											<SelectItem value="enforce">Enforce</SelectItem>
										</SelectContent>
									</Select>
								}
								footer={
									<>
										<Plan server={server} />
										<Button
											variant="ghost"
											size="sm"
											disabled={reachability.isPending}
											onClick={async () => {
												await drift
													.mutateAsync({ serverId: server.serverId })
													.then(async (result) => {
														toast.success(
															result.drift
																? "This server no longer matches what Dokploy applied"
																: "Matches what Dokploy applied",
														);
														const reach = await reachability.mutateAsync({
															serverId: server.serverId,
														});
														if (reach.findings.length) {
															toast.warning(
																reach.findings.slice(0, 2).join("; "),
															);
														} else {
															toast.success(
																`Reachability: ${reach.internal.reachable}/${reach.internal.probed} container ports reachable, ${reach.published.length} published ports as expected`,
															);
														}
														await utils.firewall.list.invalidate();
													})
													.catch(fail);
											}}
										>
											Check
										</Button>
										{server.firewall?.lastCheck?.outcome === "rolled-back" && (
											<DialogAction
												title="Apply anyway?"
												description="The last apply was rolled back because the new rules broke traffic that worked before. Applying anyway keeps the new rules even if the check fails again."
												type="destructive"
												onClick={() => applyServer(server.serverId, true)}
											>
												<Button
													variant="outline"
													size="sm"
													className="ml-auto"
													disabled={mode !== "enforce"}
												>
													Apply anyway
												</Button>
											</DialogAction>
										)}
										<Button
											size="sm"
											className={
												server.firewall?.lastCheck?.outcome === "rolled-back"
													? undefined
													: "ml-auto"
											}
											disabled={mode !== "enforce"}
											onClick={() => applyServer(server.serverId)}
										>
											Apply
										</Button>
									</>
								}
							>
								<p className="text-[13px] text-muted-foreground">
									{server.firewall?.appliedAt
										? `Applied ${new Date(server.firewall.appliedAt).toLocaleString()}`
										: "Not applied yet"}
								</p>
								{server.firewall?.lastError && (
									<p className="line-clamp-3 text-[13px] text-destructive">
										{server.firewall.lastError}
									</p>
								)}
								{server.firewall?.internalBlocked && (
									<p className="text-[13px] text-destructive">
										{server.firewall.internalBlocked}
									</p>
								)}
								<LastCheck server={server} />
							</Tile>
						);
					})}
					<Tile
						span={12}
						title="Your rules"
						description="Added on top of the automatic rules. Apply a server to put changes in place."
					>
						{rules.length === 0 ? (
							<EmptyState
								icon={ShieldCheck}
								title="No rules of your own"
								description="The automatic rules already cover SSH, web traffic and what Dokploy runs. Add a rule for anything else."
								className="border-0 px-0 py-1"
							/>
						) : (
							<Table>
								<TableHeader>
									<TableRow className="hover:bg-transparent">
										<TableHead className="pl-0">Action</TableHead>
										<TableHead>Port</TableHead>
										<TableHead>From</TableHead>
										<TableHead>Applies to</TableHead>
										<TableHead className="w-full">Note</TableHead>
										<TableHead className="pr-0">
											<span className="sr-only">Actions</span>
										</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{rules.map((rule) => (
										<TableRow key={rule.id}>
											<TableCell className="pl-0">
												<Badge variant="outline" className="uppercase">
													{rule.action}
												</Badge>
											</TableCell>
											<TableCell className="font-mono text-xs">
												{rule.protocol}/{rule.port}
											</TableCell>
											<TableCell className="text-muted-foreground">
												{sourceLabel(rule.source, data?.networks ?? [])}
											</TableCell>
											<TableCell className="text-muted-foreground">
												{rule.chain === "docker" ? "Published port" : "Server"}
											</TableCell>
											<TableCell className="max-w-0 truncate text-muted-foreground">
												{rule.comment}
											</TableCell>
											<TableCell className="pr-0 text-right">
												<DialogAction
													title="Delete this rule?"
													description="Apply afterwards to remove it from the server."
													type="destructive"
													onClick={async () => {
														await removeRule
															.mutateAsync({ id: rule.id })
															.then(async () => {
																toast.success("Deleted");
																await utils.firewall.invalidate();
															})
															.catch(fail);
													}}
												>
													<Button
														variant="danger"
														size="icon-sm"
														aria-label="Delete rule"
													>
														<Trash2 className="size-4" />
													</Button>
												</DialogAction>
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						)}
					</Tile>
				</Bento>
			)}
		</PageContainer>
	);
};
