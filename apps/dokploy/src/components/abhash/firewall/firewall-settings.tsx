import { Link } from "@tanstack/react-router";
import { AlertTriangle, Plus, Server, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState, Section } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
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

const AddRule = ({ servers }: { servers: ServerRow[] }) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [serverId, setServerId] = useState(servers[0]?.serverId ?? "");
	const [chain, setChain] = useState<"input" | "docker">("input");
	const [action, setAction] = useState<"allow" | "deny" | "limit">("allow");
	const [protocol, setProtocol] = useState<"tcp" | "udp">("tcp");
	const [port, setPort] = useState("");
	const [sourceKind, setSourceKind] = useState<"any" | "cidr" | "mesh">("any");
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
						<Select
							value={sourceKind}
							onValueChange={(value) =>
								setSourceKind(value as "any" | "cidr" | "mesh")
							}
						>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="any">Anywhere</SelectItem>
								<SelectItem value="mesh">The secure network</SelectItem>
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
											: { kind: sourceKind },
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
	const removeRule = api.firewall.removeRule.useMutation();
	const servers = data?.servers ?? [];
	const rules = data?.rules ?? [];
	const hasServers = servers.length > 0;

	return (
		<PageContainer>
			<PageHeader
				title="Firewall"
				description="Rules derived per server, applied with an automatic rollback."
				actions={hasServers ? <AddRule servers={servers} /> : undefined}
			/>

			{data && !hasServers && (
				<EmptyState
					icon={Server}
					title="No servers yet"
					description="Add a server first, then choose how Dokploy manages its firewall."
					action={
						<Button size="sm" variant="outline" asChild>
							<Link to="/dashboard/settings/servers">Go to servers</Link>
						</Button>
					}
				/>
			)}

			{hasServers && (
				<Section
					title="Servers"
					description="Off leaves the firewall alone, audit only shows the rules, enforce applies them."
				>
					<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
						<div className="hidden grid-cols-[minmax(0,1fr)_8rem_auto] gap-x-4 py-2 text-xs font-medium text-muted-foreground md:grid">
							<span>Server</span>
							<span>Mode</span>
							<span className="sr-only">Actions</span>
						</div>
						{servers.map((server) => {
							const mode = (server.firewall?.mode ?? "off") as Mode;
							return (
								<div
									key={server.serverId}
									className="grid min-h-14 grid-cols-1 items-center gap-x-4 gap-y-2 py-3 md:grid-cols-[minmax(0,1fr)_8rem_auto]"
								>
									<div className="min-w-0">
										<div className="flex items-center gap-2">
											<span className="truncate font-medium">
												{server.name}
											</span>
											{server.firewall?.driftedAt && (
												<Badge variant="orange">drifted</Badge>
											)}
										</div>
										<p className="truncate text-[13px] text-muted-foreground">
											{MODE_HELP[mode]}
											{server.firewall?.appliedAt
												? ` · applied ${new Date(server.firewall.appliedAt).toLocaleString()}`
												: ""}
										</p>
										{server.firewall?.lastError && (
											<p className="truncate text-[13px] text-destructive">
												{server.firewall.lastError}
											</p>
										)}
									</div>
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
											className="w-32"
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
									<div className="flex flex-wrap items-center gap-2 md:justify-end">
										<Plan server={server} />
										<Button
											variant="ghost"
											size="sm"
											onClick={async () => {
												await drift
													.mutateAsync({ serverId: server.serverId })
													.then(async (result) => {
														toast.success(
															result.drift
																? "This server no longer matches what Dokploy applied"
																: "Matches what Dokploy applied",
														);
														await utils.firewall.list.invalidate();
													})
													.catch(fail);
											}}
										>
											Check
										</Button>
										<Button
											size="sm"
											disabled={mode !== "enforce"}
											onClick={async () => {
												await apply
													.mutateAsync({ serverIds: [server.serverId] })
													.then((result) =>
														toast.success(
															result.approvalId
																? "Waiting for approval"
																: "Applying — follow it in Activity",
														),
													)
													.catch(fail);
											}}
										>
											Apply
										</Button>
									</div>
								</div>
							);
						})}
					</div>
				</Section>
			)}

			{hasServers && (
				<Section
					title="Your rules"
					description="Added on top of the automatic rules. Apply a server to put changes in place."
				>
					{rules.length === 0 ? (
						<EmptyState
							icon={ShieldCheck}
							title="No rules of your own"
							description="The automatic rules already cover SSH, web traffic and what Dokploy runs. Add a rule for anything else."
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
											{rule.source.kind === "cidr"
												? rule.source.value
												: rule.source.kind}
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
				</Section>
			)}
		</PageContainer>
	);
};
