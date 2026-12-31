import { formatDistanceToNow } from "date-fns";
import { Bot, Check, Copy, Pencil, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ShowApiKeys } from "~/components/dashboard/settings/api/show-api-keys";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	EmptyState,
	SettingRow,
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
import { Switch } from "~/components/ui/switch";
import { api, type RouterOutputs } from "~/utils/api";
import { AppConnections } from "./app-connections";
import { AssistantActivity } from "./assistant-activity";
import { AssistantPolicyTiles } from "./assistant-policy";

type Agent = RouterOutputs["agents"]["list"][number];
type ApprovalMode = "destructive" | "all" | "none";

const fail = (error: Error) => toast.error(error.message);

/** Creates an agent, or edits one when `agent` is given. */
const AgentDialog = ({ agent }: { agent?: Agent }) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState(agent?.name ?? "");
	const [description, setDescription] = useState(agent?.description ?? "");
	const [role, setRole] = useState<"member" | "admin">(
		agent?.role === "admin" ? "admin" : "member",
	);
	const create = api.agents.create.useMutation();
	const update = api.agents.update.useMutation();
	const reset = () => {
		setName(agent?.name ?? "");
		setDescription(agent?.description ?? "");
		setRole(agent?.role === "admin" ? "admin" : "member");
	};
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) reset();
			}}
		>
			<DialogTrigger asChild>
				{agent ? (
					<Button
						variant="ghost"
						size="icon"
						className="size-8 text-muted-foreground"
						aria-label={`Edit ${agent.name}`}
					>
						<Pencil className="size-4" />
					</Button>
				) : (
					<Button>
						<Plus className="size-4" />
						New agent
					</Button>
				)}
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{agent ? `Edit ${agent.name}` : "New agent"}
					</DialogTitle>
					<DialogDescription>
						A service account with its own keys. It shows up as an agent, never
						as a person, everywhere in the dashboard.
					</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					<div className="flex flex-col gap-1.5">
						<Label>Name</Label>
						<Input
							value={name}
							placeholder="Claude"
							onChange={(e) => setName(e.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label>What it does</Label>
						<Input
							value={description}
							placeholder="Deploys and watches the staging projects"
							onChange={(e) => setDescription(e.target.value)}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label>Base role</Label>
						<Select
							value={role}
							onValueChange={(value) => setRole(value as "member" | "admin")}
						>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="member">
									Member (access you grant it)
								</SelectItem>
								<SelectItem value="admin">Admin (everything)</SelectItem>
							</SelectContent>
						</Select>
					</div>
				</div>
				<DialogFooter>
					<Button
						disabled={!name.trim()}
						isLoading={create.isPending || update.isPending}
						onClick={async () => {
							const done = agent
								? update.mutateAsync({ id: agent.id, name, description, role })
								: create.mutateAsync({ name, description, role });
							await done
								.then(async () => {
									toast.success(agent ? "Saved" : `${name} created`);
									await utils.agents.list.invalidate();
									await utils.user.all.invalidate();
									setOpen(false);
								})
								.catch(fail);
						}}
					>
						{agent ? "Save" : "Create"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

const NewKey = ({ agent }: { agent: Agent }) => {
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("Default key");
	const [readOnly, setReadOnly] = useState(false);
	const [approvalMode, setApprovalMode] = useState<ApprovalMode>("destructive");
	const [allow, setAllow] = useState("");
	const [ips, setIps] = useState("");
	const [expiresInDays, setExpiresInDays] = useState("90");
	const [perMinute, setPerMinute] = useState("");
	const [issued, setIssued] = useState<string | null>(null);
	const create = api.agents.createKey.useMutation();
	const split = (value: string) =>
		value
			.split(/[\s,]+/)
			.map((item) => item.trim())
			.filter(Boolean);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setIssued(null);
			}}
		>
			<DialogTrigger asChild>
				<Button variant="outline" size="sm">
					New key
				</Button>
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>New key for {agent.name}</DialogTitle>
					<DialogDescription>
						Shown once. Carries the agent's access, narrowed by these limits.
					</DialogDescription>
				</DialogHeader>
				{issued ? (
					<div className="flex items-start gap-2">
						<pre className="flex-1 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-xs break-all">
							{issued}
						</pre>
						<Button
							variant="ghost"
							size="icon"
							aria-label="Copy"
							onClick={async () => {
								await navigator.clipboard.writeText(issued);
								toast.success("Copied");
							}}
						>
							<Copy className="size-4" />
						</Button>
					</div>
				) : (
					<div className="flex flex-col gap-3">
						<div className="grid gap-3 sm:grid-cols-2">
							<div className="flex flex-col gap-1.5">
								<Label>Name</Label>
								<Input value={name} onChange={(e) => setName(e.target.value)} />
							</div>
							<div className="flex flex-col gap-1.5">
								<Label>Expires in (days, blank = never)</Label>
								<Input
									value={expiresInDays}
									inputMode="numeric"
									onChange={(e) => setExpiresInDays(e.target.value)}
								/>
							</div>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label>Requests per minute (blank = no limit)</Label>
							<Input
								value={perMinute}
								inputMode="numeric"
								placeholder="No limit"
								onChange={(e) => setPerMinute(e.target.value)}
							/>
						</div>
						<SettingRow
							htmlFor="agent-key-read-only"
							label="Read-only"
							description="The key can read but never change anything."
							control={
								<Switch
									id="agent-key-read-only"
									checked={readOnly}
									onCheckedChange={setReadOnly}
								/>
							}
						/>
						<div className="flex flex-col gap-1.5">
							<Label>Human approval</Label>
							<Select
								value={approvalMode}
								onValueChange={(value) =>
									setApprovalMode(value as ApprovalMode)
								}
							>
								<SelectTrigger>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="destructive">
										For destructive actions (recommended)
									</SelectItem>
									<SelectItem value="all">For everything it runs</SelectItem>
									<SelectItem value="none">Never ask</SelectItem>
								</SelectContent>
							</Select>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label>Only these calls (optional)</Label>
							<Input
								value={allow}
								placeholder="project.*, application.one, abhashJobs.*"
								onChange={(e) => setAllow(e.target.value)}
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label>Only from these addresses (optional)</Label>
							<Input
								value={ips}
								placeholder="100.97.0.0/16, 10.0.0.5"
								onChange={(e) => setIps(e.target.value)}
							/>
						</div>
					</div>
				)}
				{!issued && (
					<DialogFooter>
						<Button
							isLoading={create.isPending}
							onClick={async () => {
								await create
									.mutateAsync({
										agentId: agent.id,
										name,
										expiresInDays: expiresInDays ? Number(expiresInDays) : null,
										requestsPerMinute: perMinute ? Number(perMinute) : null,
										policy: {
											readOnly,
											approvalMode,
											allow: split(allow),
											ipAllowList: split(ips),
										},
									})
									.then(async (key) => {
										setIssued(key.key);
										await utils.agents.list.invalidate();
									})
									.catch(fail);
							}}
						>
							Create key
						</Button>
					</DialogFooter>
				)}
			</DialogContent>
		</Dialog>
	);
};

const Approvals = () => {
	const utils = api.useUtils();
	const { data: approvals } = api.agents.approvals.list.useQuery(
		{ status: "pending" },
		{ refetchInterval: 15_000 },
	);
	const decide = api.agents.approvals.decide.useMutation();
	if (!approvals?.length) return null;
	return (
		<Tile
			span={12}
			title="Waiting for you"
			description="Agent actions that need a person to approve them."
		>
			<ul className="divide-y divide-border/70">
				{approvals.map((approval) => (
					<li
						key={approval.id}
						className="flex min-h-14 items-center gap-2 py-3 first:pt-0 last:pb-0"
					>
						<div className="min-w-0 flex-1">
							<p className="truncate text-sm font-medium">{approval.summary}</p>
							<p className="truncate text-[13px] text-muted-foreground">
								{approval.requester.name ?? approval.requester.type} ·{" "}
								{approval.operation} ·{" "}
								{formatDistanceToNow(new Date(approval.createdAt), {
									addSuffix: true,
								})}
							</p>
						</div>
						<Button
							variant="outline"
							size="sm"
							onClick={async () => {
								await decide
									.mutateAsync({ id: approval.id, approve: true })
									.then(async () => {
										toast.success("Approved — running now");
										await utils.agents.approvals.invalidate();
									})
									.catch(fail);
							}}
						>
							<Check className="size-4" /> Approve
						</Button>
						<Button
							variant="ghost"
							size="sm"
							onClick={async () => {
								await decide
									.mutateAsync({ id: approval.id, approve: false })
									.then(async () => {
										toast.success("Rejected");
										await utils.agents.approvals.invalidate();
									})
									.catch(fail);
							}}
						>
							<X className="size-4" /> Reject
						</Button>
					</li>
				))}
			</ul>
		</Tile>
	);
};

/**
 * One place to connect AI tools and scripts. Everyone gets their own keys,
 * which act as them with exactly their access. Owners and admins also run the
 * assistant's rules and service accounts: separate identities with their own
 * role, which a member must not be able to mint, since an account they create
 * could hold more than they do and outlive them.
 */
export const AgentsSettings = () => {
	const { data: me } = api.user.get.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const admin = me?.role === "owner" || me?.role === "admin";

	return (
		<PageContainer>
			<PageHeader
				title="Agents"
				description={
					admin
						? "Your own keys for AI tools and scripts, the assistant's rules, and service accounts with scoped keys."
						: "Connect Claude Code, Codex, Cursor or a script with your own key. It can do what you can, nothing more."
				}
				actions={admin ? <AgentDialog /> : undefined}
			/>
			<Bento>
				{permissions?.api.read && <ShowApiKeys span={12} />}
				<AppConnections />
				{admin && <AdminSections />}
			</Bento>
		</PageContainer>
	);
};

const AdminSections = () => {
	const utils = api.useUtils();
	const { data: agents } = api.agents.list.useQuery();
	const update = api.agents.update.useMutation();
	const remove = api.agents.remove.useMutation();
	const revoke = api.agents.revokeKey.useMutation();

	return (
		<>
			<Approvals />
			<AssistantPolicyTiles />
			<AssistantActivity />

			{!agents &&
				[0, 1, 2].map((tile) => <TileSkeleton key={tile} span={4} lines={3} />)}

			{agents?.length === 0 && (
				<EmptyState
					icon={Bot}
					title="No agents yet"
					description="Create an agent to give a script or an AI tool its own keys, with limits you set."
				/>
			)}

			{agents?.map((agent) => (
				<Tile
					key={agent.id}
					span={4}
					title={
						<span className="flex min-w-0 items-center gap-2">
							<span className="truncate">{agent.name}</span>
							<Badge variant="secondary">
								{agent.role === "admin" ? "Admin" : "Member"}
							</Badge>
							{!agent.enabled && <Badge variant="orange">paused</Badge>}
						</span>
					}
					description={agent.description || "No description"}
					footer={
						<>
							<NewKey agent={agent} />
							<Button
								variant="ghost"
								size="sm"
								onClick={async () => {
									await update
										.mutateAsync({ id: agent.id, enabled: !agent.enabled })
										.then(async () => {
											await utils.agents.list.invalidate();
										})
										.catch(fail);
								}}
							>
								{agent.enabled ? "Pause" : "Resume"}
							</Button>
							<div className="ml-auto flex items-center gap-1">
								<AgentDialog agent={agent} />
								<DialogAction
									title={`Delete ${agent.name}?`}
									description="Its keys stop working immediately."
									type="destructive"
									onClick={async () => {
										await remove
											.mutateAsync({ id: agent.id })
											.then(async () => {
												toast.success(`${agent.name} deleted`);
												await utils.agents.list.invalidate();
											})
											.catch(fail);
									}}
								>
									<Button
										variant="ghost"
										size="icon"
										className="size-8 text-muted-foreground hover:text-destructive"
										aria-label={`Delete ${agent.name}`}
									>
										<Trash2 className="size-4" />
									</Button>
								</DialogAction>
							</div>
						</>
					}
				>
					{agent.keys.length === 0 ? (
						<p className="text-[13px] text-muted-foreground">No keys yet.</p>
					) : (
						<ul className="flex flex-col divide-y divide-border/50 text-xs text-muted-foreground">
							{agent.keys.map((key) => (
								<li
									key={key.id}
									className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-1.5 first:pt-0"
								>
									<div className="flex min-w-0 flex-col gap-0.5">
										<span className="flex min-w-0 items-center gap-2">
											<code className="shrink-0 font-mono">{key.start}…</code>
											<span className="truncate text-foreground">
												{key.name}
											</span>
										</span>
										<span className="truncate">
											{key.rateLimitEnabled
												? `${key.rateLimitMax}/min`
												: "no rate limit"}
											{" · "}
											{key.lastRequest
												? `used ${formatDistanceToNow(new Date(key.lastRequest), { addSuffix: true })}`
												: "never used"}
										</span>
									</div>
									<Button
										variant="danger"
										size="xs"
										onClick={async () => {
											await revoke
												.mutateAsync({ agentId: agent.id, keyId: key.id })
												.then(async () => {
													toast.success("Key revoked");
													await utils.agents.list.invalidate();
												})
												.catch(fail);
										}}
									>
										Revoke
									</Button>
								</li>
							))}
						</ul>
					)}
				</Tile>
			))}
		</>
	);
};
