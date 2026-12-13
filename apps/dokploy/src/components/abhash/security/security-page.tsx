import { formatDistanceToNow } from "date-fns";
import {
	Atom,
	ChevronDown,
	ExternalLink,
	FileCode2,
	KeyRound,
	Loader2,
	ScanSearch,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { DocsLinks } from "~/components/abhash/docs-links";
import { DialogAction } from "~/components/shared/dialog-action";
import {
	Bento,
	EmptyState,
	SettingRow,
	StatTile,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ScrollList } from "~/components/shared/scroll-list";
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
import { Skeleton } from "~/components/ui/skeleton";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { BaselineSection } from "./baseline";
import { RunnerIsolationHint } from "./runner-isolation";

type Settings = RouterOutputs["securityCenter"]["settings"]["settings"];
type Leak = RouterOutputs["securityCenter"]["leaks"][number];
type Audit = RouterOutputs["securityCenter"]["workflows"][number];
type Layer = RouterOutputs["securityCenter"]["readiness"][number];
type Severity = Leak["severity"];

const DESCRIPTION =
	"How each server is locked down, keys pushed to your repositories, risky GitHub Actions workflows, and where post-quantum encryption is on.";

const SEVERITY: Record<
	Severity,
	{ label: string; variant: "red" | "orange" | "yellow" | "secondary" }
> = {
	critical: { label: "Critical", variant: "red" },
	high: { label: "High", variant: "orange" },
	medium: { label: "Medium", variant: "yellow" },
	low: { label: "Low", variant: "secondary" },
};

const SeverityChip = ({ severity }: { severity: Severity }) => (
	<Badge variant={SEVERITY[severity].variant} className="shrink-0">
		{SEVERITY[severity].label}
	</Badge>
);

const errorText = (error: unknown) =>
	error instanceof Error ? error.message : "Something went wrong";

const ago = (iso: string) =>
	formatDistanceToNow(new Date(iso), { addSuffix: true });

export const SecurityPage = () => (
	<PageContainer>
		<PageHeader
			title="Security"
			description={DESCRIPTION}
			actions={<DocsLinks guide="security" />}
		/>
		<Bento>
			<BaselineSection />
			<Stats />
			<LeakedKeys />
			<WorkflowAudit />
			<SecuritySettingsTile />
			<QuantumReadiness />
		</Bento>
	</PageContainer>
);

const Stats = () => {
	const { data } = api.securityCenter.overview.useQuery(undefined, {
		refetchInterval: 30_000,
	});
	const { data: layers } = api.securityCenter.readiness.useQuery();
	if (!data)
		return (
			<>
				{[0, 1, 2, 3].map((i) => (
					<div
						key={i}
						className="col-span-1 flex flex-col gap-2 rounded-xl border border-border/60 px-4 py-3.5 @3xl/bento:col-span-3"
					>
						<Skeleton className="h-3 w-24" />
						<Skeleton className="h-7 w-12" />
					</div>
				))}
			</>
		);
	const safe = layers?.filter(
		(l) => l.state === "protected" || l.state === "not-at-risk",
	).length;
	return (
		<>
			<StatTile
				label="Open leaked keys"
				value={
					<span className={cn(data.openLeaks > 0 && "text-status-failed")}>
						{data.openLeaks}
					</span>
				}
				hint={
					data.openLeaks > 0 ? "Revoke them, then mark them here" : "None open"
				}
			/>
			<StatTile
				label="Critical workflow findings"
				value={
					<span
						className={cn(
							data.criticalWorkflowFindings > 0 && "text-status-failed",
						)}
					>
						{data.criticalWorkflowFindings}
					</span>
				}
				hint={`In ${data.workflowsAudited} workflow file${data.workflowsAudited === 1 ? "" : "s"}`}
			/>
			<StatTile
				label="Repositories audited"
				value={data.reposAudited}
				hint="Audited on push, or on demand"
			/>
			<StatTile
				label="Quantum readiness"
				value={layers ? `${safe} of ${layers.length}` : "–"}
				hint="Layers protected or not at risk"
			/>
		</>
	);
};

const LeakedKeys = () => {
	const utils = api.useUtils();
	const [status, setStatus] = useState<"open" | "all">("open");
	const { data: leaks } = api.securityCenter.leaks.useQuery(
		{ status },
		{ refetchInterval: 30_000 },
	);
	const mark = api.securityCenter.setLeakStatus.useMutation({
		onSuccess: async (_, input) => {
			await Promise.all([
				utils.securityCenter.leaks.invalidate(),
				utils.securityCenter.overview.invalidate(),
			]);
			toast.success(
				input.status === "revoked"
					? "Marked as revoked"
					: input.status === "false-positive"
						? "Marked as a false positive"
						: "Reopened",
				{
					action:
						input.status !== "open"
							? {
									label: "Undo",
									onClick: () => mark.mutate({ id: input.id, status: "open" }),
								}
							: undefined,
				},
			);
		},
		onError: (error) => toast.error(error.message),
	});

	return (
		<Tile
			span={12}
			title="Leaked keys"
			description="Keys and tokens added in pushes to connected repositories. Only a masked preview is kept, never the key."
			actions={
				<Select
					value={status}
					onValueChange={(v) => setStatus(v as "open" | "all")}
				>
					<SelectTrigger className="w-32">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="open">Open</SelectItem>
						<SelectItem value="all">All</SelectItem>
					</SelectContent>
				</Select>
			}
		>
			{!leaks ? (
				<div className="flex flex-col gap-2">
					{[0, 1, 2].map((i) => (
						<Skeleton key={i} className="h-12 rounded-lg" />
					))}
				</div>
			) : leaks.length === 0 ? (
				<EmptyState
					icon={KeyRound}
					title={
						status === "open"
							? "No open leaked keys"
							: "No leaked keys found yet"
					}
					description="Every push to a repository the GitHub App can read is checked for keys in the lines it adds."
					hints={[
						"Connect a repository under Git providers if you haven't.",
						"Push as usual. GitHub tokens, AWS, Stripe, Slack, private keys and more are recognised.",
						"Revoke anything found at its provider, then mark it here.",
					]}
				/>
			) : (
				<ul className="flex flex-col divide-y divide-border/60">
					{leaks.map((leak) => (
						<LeakRow
							key={leak.id}
							leak={leak}
							busy={mark.isPending}
							onMark={(next) => mark.mutate({ id: leak.id, status: next })}
						/>
					))}
				</ul>
			)}
		</Tile>
	);
};

const LeakRow = ({
	leak,
	busy,
	onMark,
}: {
	leak: Leak;
	busy: boolean;
	onMark: (status: "open" | "revoked" | "false-positive") => void;
}) => (
	<li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 py-2.5 transition-colors duration-100 hover:bg-muted/20">
		<SeverityChip severity={leak.severity} />
		<div className="flex min-w-0 flex-1 basis-64 flex-col">
			<span className="truncate text-sm">
				<span className="font-medium">{leak.ruleName}</span>
				<span className="font-mono text-[13px] text-muted-foreground">
					{" "}
					{leak.preview}
				</span>
			</span>
			<span className="truncate text-[13px] text-muted-foreground">
				{leak.repo} ·{" "}
				<span className="font-mono">
					{leak.file}:{leak.line}
				</span>{" "}
				· {leak.commit.slice(0, 7)} · first seen {ago(leak.firstSeenAt)}
				{leak.seenCount > 1 && ` · seen ${leak.seenCount} times`}
			</span>
		</div>
		{leak.status !== "open" && (
			<Badge variant={leak.status === "revoked" ? "green" : "outline"}>
				{leak.status === "revoked" ? "Revoked" : "False positive"}
			</Badge>
		)}
		<div className="flex items-center gap-1">
			{leak.url && (
				<Button variant="ghost" size="sm" asChild>
					<a href={leak.url} target="_blank" rel="noreferrer">
						GitHub <ExternalLink className="size-3" />
					</a>
				</Button>
			)}
			{leak.status === "open" ? (
				<>
					<Button
						variant="outline"
						size="sm"
						disabled={busy}
						onClick={() => onMark("revoked")}
					>
						Mark as revoked
					</Button>
					<Button
						variant="ghost"
						size="sm"
						disabled={busy}
						onClick={() => onMark("false-positive")}
					>
						False positive
					</Button>
				</>
			) : (
				<Button
					variant="ghost"
					size="sm"
					disabled={busy}
					onClick={() => onMark("open")}
				>
					Reopen
				</Button>
			)}
		</div>
	</li>
);

const WorkflowAudit = () => {
	const utils = api.useUtils();
	const { data: audits } = api.securityCenter.workflows.useQuery(undefined, {
		refetchInterval: 60_000,
	});
	const { data: hub } = api.githubHub.overview.useQuery();
	const [picked, setPicked] = useState("");
	const auditNow = api.securityCenter.auditNow.useMutation({
		onSuccess: async (result) => {
			await Promise.all([
				utils.securityCenter.workflows.invalidate(),
				utils.securityCenter.overview.invalidate(),
			]);
			const findings = result.reduce((sum, a) => sum + a.findings.length, 0);
			toast.success(
				result.length === 0
					? "No workflow files on the default branch"
					: `Audited ${result.length} file${result.length === 1 ? "" : "s"}, ${findings} finding${findings === 1 ? "" : "s"}`,
			);
		},
		onError: (error) => toast.error(error.message),
	});

	const choices = useMemo(
		() =>
			(hub?.accounts ?? []).flatMap((a) =>
				a.repos
					.filter((r) => !r.archived)
					.map((r) => ({
						value: `${a.githubId}|${r.fullName}`,
						label: r.fullName,
					})),
			),
		[hub],
	);

	return (
		<Tile
			span={12}
			title="Workflow audit"
			description="GitHub Actions files are checked when a push changes them. Each finding has the line, what could go wrong and a fix."
			actions={
				choices.length > 0 && (
					<div className="flex items-center gap-2">
						<Select value={picked} onValueChange={setPicked}>
							<SelectTrigger className="w-56 max-w-[60vw]">
								<SelectValue placeholder="Pick a repository" />
							</SelectTrigger>
							<SelectContent>
								{choices.map((c) => (
									<SelectItem key={c.value} value={c.value}>
										{c.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							variant="outline"
							disabled={!picked}
							isLoading={auditNow.isPending}
							onClick={() => {
								const [githubId, repo] = picked.split("|");
								if (githubId && repo) auditNow.mutate({ githubId, repo });
							}}
						>
							<ScanSearch className="size-4" />
							Audit now
						</Button>
					</div>
				)
			}
		>
			{!audits ? (
				<div className="flex flex-col gap-2">
					{[0, 1, 2].map((i) => (
						<Skeleton key={i} className="h-14 rounded-lg" />
					))}
				</div>
			) : audits.length === 0 ? (
				<EmptyState
					icon={FileCode2}
					title="No workflows audited yet"
					description="Pick a repository and audit it now, or push a change to a file in .github/workflows."
					hints={[
						"Script injection through titles, bodies and branch names",
						"pull_request_target or workflow_run that checks out pull request code",
						"Unpinned actions, write-all tokens and curl | sh",
					]}
				/>
			) : (
				<ul className="flex flex-col gap-2">
					{audits.map((audit) => (
						<AuditRow key={`${audit.repo}|${audit.path}`} audit={audit} />
					))}
				</ul>
			)}
		</Tile>
	);
};

const worstOf = (audit: Audit): Severity | null => {
	for (const s of ["critical", "high", "medium", "low"] as const)
		if (audit.findings.some((f) => f.severity === s)) return s;
	return null;
};

const AuditRow = ({ audit }: { audit: Audit }) => {
	const worst = worstOf(audit);
	const [open, setOpen] = useState(worst === "critical");
	const fileUrl = `https://github.com/${audit.repo}/blob/${audit.sha}/${audit.path}`;
	return (
		<li className="rounded-lg border border-border/60 transition-colors duration-100 hover:border-border">
			<button
				type="button"
				onClick={() => setOpen(!open)}
				className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-left"
				aria-expanded={open}
			>
				{worst ? (
					<SeverityChip severity={worst} />
				) : (
					<Badge variant="green">Clean</Badge>
				)}
				<span className="flex min-w-0 flex-1 basis-56 flex-col">
					<span className="truncate text-sm">
						<span className="font-medium">{audit.repo}</span>
						<span className="font-mono text-[13px] text-muted-foreground">
							{" "}
							{audit.path}
						</span>
					</span>
					<span className="truncate text-[13px] text-muted-foreground">
						{audit.findings.length} finding
						{audit.findings.length === 1 ? "" : "s"} · {audit.sha.slice(0, 7)} ·
						audited {ago(audit.auditedAt)}
						{audit.ai &&
							` · AI review: ${audit.ai.error ? "failed" : `${audit.ai.findings.length} note${audit.ai.findings.length === 1 ? "" : "s"}`}`}
					</span>
				</span>
				<ChevronDown
					className={cn(
						"size-4 text-muted-foreground transition-transform duration-150",
						open && "rotate-180",
					)}
				/>
			</button>
			{open && (
				<div className="flex flex-col gap-3 border-t border-border/60 px-3 py-3">
					{audit.findings.length === 0 && (
						<p className="text-[13px] text-muted-foreground">
							Nothing found in this file.
						</p>
					)}
					{audit.findings.map((f) => (
						<div
							key={`${f.check}-${f.line}-${f.title}`}
							className="flex flex-col gap-1.5"
						>
							<div className="flex min-w-0 flex-wrap items-center gap-2">
								<SeverityChip severity={f.severity} />
								<span className="text-sm font-medium">{f.title}</span>
								<a
									href={`${fileUrl}#L${f.line}`}
									target="_blank"
									rel="noreferrer"
									className="font-mono text-[12px] text-primary hover:underline"
								>
									line {f.line}
								</a>
								{f.job && (
									<span className="text-[12px] text-muted-foreground">
										job {f.job}
									</span>
								)}
							</div>
							<p className="text-[13px] text-muted-foreground">
								{f.explanation}
							</p>
							<pre className="overflow-x-auto rounded-md border border-border/60 bg-muted/40 px-3 py-2 font-mono text-[12px] leading-5">
								{f.fix}
							</pre>
						</div>
					))}
					{audit.ai && (
						<div className="flex flex-col gap-2 rounded-lg border border-dashed border-border px-3 py-2.5">
							<p className="flex items-center gap-2 text-[13px] font-medium">
								<span
									className="size-1.5 rounded-full bg-teal-500"
									aria-hidden
								/>
								AI review
								<span className="font-normal text-muted-foreground">
									{audit.ai.model} · {ago(audit.ai.reviewedAt)}. A second
									opinion; check it before acting.
								</span>
							</p>
							{audit.ai.error ? (
								<p className="text-[13px] text-destructive">{audit.ai.error}</p>
							) : audit.ai.findings.length === 0 ? (
								<p className="text-[13px] text-muted-foreground">
									The model found nothing to add.
								</p>
							) : (
								audit.ai.findings.map((f) => (
									<div key={f.title} className="flex flex-col gap-1">
										<div className="flex flex-wrap items-center gap-2">
											<SeverityChip severity={f.severity} />
											<span className="text-sm">{f.title}</span>
											{f.lines.length > 0 && (
												<span className="font-mono text-[12px] text-muted-foreground">
													line {f.lines.join(", ")}
												</span>
											)}
										</div>
										<p className="text-[13px] text-muted-foreground">
											{f.explanation}
										</p>
									</div>
								))
							)}
						</div>
					)}
				</div>
			)}
		</li>
	);
};

const SecuritySettingsTile = () => {
	const utils = api.useUtils();
	const { data } = api.securityCenter.settings.useQuery();
	const save = api.securityCenter.saveSettings.useMutation();
	const [draft, setDraft] = useState<Settings | null>(null);

	useEffect(() => {
		if (data && !draft) setDraft(data.settings);
	}, [data, draft]);

	if (!data || !draft) return <TileSkeleton span={7} lines={6} />;

	const persist = async (next: Settings) => {
		setDraft(next);
		try {
			const saved = await save.mutateAsync(next);
			setDraft(saved);
			await utils.securityCenter.settings.invalidate();
			toast.success("Saved");
		} catch (error) {
			setDraft(data.settings);
			toast.error(errorText(error));
		}
	};
	const set = (patch: Partial<Settings>) =>
		void persist({ ...draft, ...patch });

	return (
		<Tile
			span={7}
			title="Checks"
			description="What runs on each push, and what happens when something is found."
		>
			<div className="flex flex-col divide-y divide-border/60">
				<SettingRow
					htmlFor="sec-scan"
					label="Check pushes for leaked keys"
					description="Only the lines a push adds. Findings alert the channels below."
					control={
						<Switch
							id="sec-scan"
							checked={draft.scanPushes}
							onCheckedChange={(scanPushes) => set({ scanPushes })}
						/>
					}
				/>
				<SettingRow
					htmlFor="sec-audit"
					label="Audit workflow files on push"
					description="When a push changes .github/workflows."
					control={
						<Switch
							id="sec-audit"
							checked={draft.auditWorkflows}
							onCheckedChange={(auditWorkflows) => set({ auditWorkflows })}
						/>
					}
				/>
				<SettingRow
					htmlFor="sec-block"
					label="Block risky workflows"
					description="Jobs from a workflow with a critical finding at that commit don't get a Dokploy runner. GitHub-hosted runners aren't affected."
					control={
						<Switch
							id="sec-block"
							checked={draft.blockRisky}
							onCheckedChange={(blockRisky) => set({ blockRisky })}
						/>
					}
				/>
				<SettingRow
					htmlFor="sec-ai"
					label="AI workflow review"
					description={
						data.aiProviders.length === 0
							? "Add an AI provider under Settings > AI first."
							: "Sends a changed workflow file, with keys masked, to your AI provider. Shown next to the audit."
					}
					control={
						<Switch
							id="sec-ai"
							checked={draft.aiReview}
							disabled={data.aiProviders.length === 0}
							onCheckedChange={(aiReview) => set({ aiReview })}
						/>
					}
				/>
			</div>
			{draft.aiReview && data.aiProviders.length > 1 && (
				<Select
					value={draft.aiId ?? "first"}
					onValueChange={(v) => set({ aiId: v === "first" ? null : v })}
				>
					<SelectTrigger className="w-64">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="first">First enabled provider</SelectItem>
						{data.aiProviders.map((p) => (
							<SelectItem key={p.aiId} value={p.aiId}>
								{p.name} · {p.model}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			)}
			<div className="flex flex-col gap-2">
				<p className="text-sm font-medium">Leaked key alerts</p>
				{data.channels.length === 0 ? (
					<p className="text-[13px] text-muted-foreground">
						No notification channels yet. Add one under Settings &gt;
						Notifications.
					</p>
				) : (
					<ul className="flex flex-col gap-1.5">
						{data.channels.map((c) => {
							const id = `sec-channel-${c.notificationId}`;
							const all = draft.notificationIds.length === 0;
							return (
								<li
									key={c.notificationId}
									className="flex items-center gap-3 rounded-lg border border-border/60 px-3 py-2"
								>
									<Checkbox
										id={id}
										checked={
											all || draft.notificationIds.includes(c.notificationId)
										}
										onCheckedChange={(on) => {
											const current = all
												? data.channels.map((x) => x.notificationId)
												: draft.notificationIds;
											const next =
												on === true
													? [...new Set([...current, c.notificationId])]
													: current.filter((x) => x !== c.notificationId);
											set({
												notificationIds:
													next.length === data.channels.length ? [] : next,
											});
										}}
									/>
									<label
										htmlFor={id}
										className="min-w-0 flex-1 truncate text-sm"
									>
										{c.name}
									</label>
									<span className="text-[12px] text-muted-foreground">
										{c.notificationType}
									</span>
								</li>
							);
						})}
					</ul>
				)}
				<p className="text-[13px] text-muted-foreground">
					A channel needs the Leaked key event on, in its settings or a rule.
					One limited to some projects only hears about repositories deployed in
					them.
				</p>
			</div>
			<RunnerIsolationHint />
		</Tile>
	);
};

const STATE: Record<
	Layer["state"],
	{ label: string; variant: "green" | "yellow" | "red" | "blue" }
> = {
	protected: { label: "Post-quantum", variant: "green" },
	"not-at-risk": { label: "Not at risk", variant: "blue" },
	partial: { label: "Classical", variant: "yellow" },
	exposed: { label: "Not protected", variant: "red" },
};

const QuantumReadiness = () => {
	const utils = api.useUtils();
	const { data: layers } = api.securityCenter.readiness.useQuery();
	const { data: targets } = api.securityCenter.pqTls.useQuery();
	const { data: mesh } = api.mesh.list.useQuery();
	const [checkMesh, setCheckMesh] = useState(false);
	const { data: rosenpass, isFetching: readingMesh } =
		api.securityCenter.rosenpass.useQuery(undefined, {
			enabled: checkMesh,
		});
	const setTls = api.securityCenter.setPqTls.useMutation({
		onSuccess: async () => {
			await Promise.all([
				utils.securityCenter.pqTls.invalidate(),
				utils.securityCenter.readiness.invalidate(),
			]);
			toast.success("Traefik picks up the change within a few seconds");
		},
		onError: (error) => toast.error(error.message),
	});
	const applyRosenpass = api.securityCenter.applyRosenpass.useMutation({
		onSuccess: (r) =>
			r.failed.length > 0
				? toast.error(`Couldn't reach ${r.failed.join(", ")}`)
				: toast.success(
						`Reconnecting ${r.applied} server${r.applied === 1 ? "" : "s"}. Check again in a minute.`,
					),
		onError: (error) => toast.error(error.message),
	});
	const netbird = mesh?.providers.find((p) => p.active && p.kind === "netbird");

	if (!layers) return <TileSkeleton span={5} lines={7} />;

	return (
		<Tile
			span={5}
			title="Quantum readiness"
			description="Each layer and whether its encryption holds up against recorded traffic being broken later."
		>
			<ScrollList maxHeight="34rem" label="Encryption layers">
				<ul className="flex flex-col gap-2">
					{layers.map((layer) => (
						<li
							key={layer.id}
							className="flex min-w-0 flex-col gap-1 rounded-lg border border-border/60 px-3 py-2"
						>
							<div className="flex items-center justify-between gap-2">
								<span className="flex items-center gap-2 text-sm font-medium">
									<Atom
										className="size-3.5 text-muted-foreground"
										aria-hidden
									/>
									{layer.name}
								</span>
								<Badge variant={STATE[layer.state].variant}>
									{STATE[layer.state].label}
								</Badge>
							</div>
							<p className="text-[13px] text-muted-foreground">
								{layer.detail}
							</p>
							{layer.id === "https" && (
								<div className="flex flex-col gap-1.5 pt-1">
									{!targets ? (
										<Skeleton className="h-8 rounded-md" />
									) : (
										<ScrollList maxHeight="13rem" label="Servers">
											{targets.map((t) => (
												<div
													key={t.id}
													className="flex flex-wrap items-center gap-2 text-[13px]"
												>
													<span className="min-w-0 flex-1 truncate">
														{t.name}
														<span className="text-muted-foreground">
															{" "}
															·{" "}
															{t.error ??
																(t.traefikVersion
																	? `Traefik ${t.traefikVersion}`
																	: "Traefik version unknown")}
														</span>
													</span>
													{t.on ? (
														<DialogAction
															title="Turn off post-quantum HTTPS?"
															description={`Removes Dokploy's TLS option file on ${t.name}. Traefik falls back to its own defaults.`}
															type="default"
															onClick={() =>
																setTls.mutate({ target: t.id, on: false })
															}
														>
															<Button
																variant="ghost"
																size="sm"
																disabled={setTls.isPending}
															>
																Turn off
															</Button>
														</DialogAction>
													) : t.supported && !t.conflict ? (
														<DialogAction
															title="Turn on post-quantum HTTPS?"
															description={`Writes a default TLS option on ${t.name}: hybrid X25519MLKEM768 first, then X25519 and P-256, and TLS 1.2 at least. Clients older than TLS 1.2 stop connecting.`}
															type="default"
															onClick={() =>
																setTls.mutate({ target: t.id, on: true })
															}
														>
															<Button
																variant="outline"
																size="sm"
																disabled={setTls.isPending}
															>
																Turn on
															</Button>
														</DialogAction>
													) : (
														<span className="text-muted-foreground">
															{t.conflict
																? "Your own TLS options are set"
																: t.error
																	? ""
																	: "Needs Traefik 3.5+"}
														</span>
													)}
												</div>
											))}
										</ScrollList>
									)}
								</div>
							)}
							{layer.id === "mesh" && netbird && (
								<div className="flex flex-col gap-1.5 pt-1">
									{rosenpass?.map((s) => (
										<div
											key={s.serverId}
											className="flex items-center justify-between gap-2 text-[13px]"
										>
											<span className="truncate">{s.name}</span>
											<span className="text-muted-foreground">
												{s.error
													? "Couldn't read"
													: s.rosenpass === null
														? "Unknown"
														: s.rosenpass
															? "Rosenpass on"
															: "Rosenpass off"}
											</span>
										</div>
									))}
									<div className="flex flex-wrap gap-2">
										<Button
											variant="ghost"
											size="sm"
											onClick={() =>
												checkMesh
													? void utils.securityCenter.rosenpass.invalidate()
													: setCheckMesh(true)
											}
										>
											{readingMesh && (
												<Loader2 className="size-3.5 animate-spin" />
											)}
											Check servers
										</Button>
										<DialogAction
											title={
												netbird.settings.rosenpass
													? "Turn on Rosenpass on joined servers?"
													: "Turn off Rosenpass on joined servers?"
											}
											description="Each server's NetBird client reconnects, so the mesh drops for a few seconds on each one. Running containers keep running."
											type="default"
											onClick={() =>
												applyRosenpass.mutate({
													on: !!netbird.settings.rosenpass,
												})
											}
										>
											<Button
												variant="outline"
												size="sm"
												isLoading={applyRosenpass.isPending}
											>
												{netbird.settings.rosenpass
													? "Apply to joined servers"
													: "Turn off on joined servers"}
											</Button>
										</DialogAction>
									</div>
								</div>
							)}
						</li>
					))}
				</ul>
			</ScrollList>
		</Tile>
	);
};
