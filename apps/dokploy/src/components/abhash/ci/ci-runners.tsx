import { CI_GRANTS } from "@dokploy/server/services/abhash/github/app-grants";
import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import {
	Check,
	Copy,
	ExternalLink,
	KeyRound,
	Loader2,
	Plus,
	ShieldAlert,
	Trash2,
	Workflow,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { DocsLinks } from "~/components/abhash/docs-links";
import { RunnerIsolationHint } from "~/components/abhash/security/runner-isolation";
import {
	Bento,
	EmptyState,
	FormGrid,
	SettingRow,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TileSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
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
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "~/components/ui/sheet";
import { Switch } from "~/components/ui/switch";
import { api, type RouterOutputs } from "~/utils/api";

type Settings = RouterOutputs["ci"]["settings"]["settings"];
type Job = RouterOutputs["ci"]["jobs"][number];
type Repo = RouterOutputs["ci"]["repos"][number];

const DESCRIPTION =
	"Run GitHub Actions jobs on your build servers. Each job gets a fresh runner and its own Docker daemon, both removed when the job ends.";

const RUNS_ON = "runs-on: [self-hosted, dokploy]";

const errorText = (error: unknown) =>
	error instanceof Error ? error.message : "Something went wrong";

export const CiRunnersContent = () => (
	<Bento>
		<RunnerSettings />
		<Setup />
		<Repositories />
		<RecentJobs />
	</Bento>
);

export const CiRunnersPage = () => (
	<PageContainer>
		<PageHeader
			title="CI runners"
			description={DESCRIPTION}
			actions={
				<div className="flex flex-wrap gap-2">
					<Button variant="outline" size="sm" asChild>
						<Link to="/dashboard/settings/security">
							<ShieldAlert className="size-4" />
							Security
						</Link>
					</Button>
					<DocsLinks guide="ci-cd" />
				</div>
			}
		/>
		<CiRunnersContent />
	</PageContainer>
);

const NumberField = ({
	id,
	label,
	unit,
	hint,
	value,
	step = 1,
	min,
	onChange,
}: {
	id: string;
	label: string;
	unit: string;
	hint: string;
	value: number;
	step?: number;
	min: number;
	onChange: (value: number) => void;
}) => (
	<div className="flex min-w-0 flex-col gap-1.5">
		<Label htmlFor={id}>{label}</Label>
		<div className="flex items-center gap-2">
			<Input
				id={id}
				type="number"
				min={min}
				step={step}
				className="w-24 tabular-nums"
				value={value}
				onChange={(event) => onChange(Number(event.target.value) || min)}
			/>
			<span className="text-[13px] text-muted-foreground">{unit}</span>
		</div>
		<p className="text-[13px] text-muted-foreground">{hint}</p>
	</div>
);

const RunnerSettings = () => {
	const utils = api.useUtils();
	const { data } = api.ci.settings.useQuery(undefined, {
		refetchInterval: 30_000,
	});
	const save = api.ci.saveSettings.useMutation();
	const [draft, setDraft] = useState<Settings | null>(null);

	useEffect(() => {
		if (data && !draft) setDraft(data.settings);
	}, [data, draft]);

	if (!data || !draft) return <TileSkeleton span={7} lines={6} />;

	const dirty = JSON.stringify(draft) !== JSON.stringify(data.settings);
	const set = (patch: Partial<Settings>) => setDraft({ ...draft, ...patch });
	const toggleServer = (id: string, on: boolean) =>
		set({
			servers: on
				? [...new Set([...draft.servers, id])]
				: draft.servers.filter((s) => s !== id),
		});

	return (
		<Tile
			span={7}
			title="Runners"
			description="Where CI jobs run and how much each one may use."
			footer={
				<>
					<Button
						disabled={!dirty}
						isLoading={save.isPending}
						onClick={async () => {
							try {
								const saved = await save.mutateAsync(draft);
								setDraft(saved);
								await utils.ci.settings.invalidate();
								toast.success("CI runners saved");
							} catch (error) {
								toast.error(errorText(error));
							}
						}}
					>
						Save
					</Button>
					{dirty && (
						<Button variant="ghost" onClick={() => setDraft(data.settings)}>
							Discard
						</Button>
					)}
				</>
			}
		>
			<div className="flex flex-col divide-y divide-border/60">
				<SettingRow
					htmlFor="ci-enabled"
					label="Run CI jobs"
					description="Jobs that ask for a Dokploy runner start on the servers below. Off, they're recorded as skipped."
					control={
						<Switch
							id="ci-enabled"
							checked={draft.enabled}
							onCheckedChange={(enabled) => set({ enabled })}
						/>
					}
				/>
				<SettingRow
					htmlFor="ci-cache"
					label="Keep a cache per repository"
					description="Docker layers survive between jobs of the same repository. Size and age follow the cleanup policy in Defaults."
					control={
						<Switch
							id="ci-cache"
							checked={draft.cache}
							onCheckedChange={(cache) => set({ cache })}
						/>
					}
				/>
			</div>

			<div className="flex flex-col gap-2">
				<p className="text-sm font-medium">Servers</p>
				{data.servers.length === 0 ? (
					<p className="text-[13px] text-muted-foreground">
						No server takes builds. Turn on Takes builds for this server, or add
						a build server, under Settings &gt; Builds.
					</p>
				) : (
					<ul className="flex flex-col gap-1.5">
						{data.servers.map((server) => {
							const id = `ci-server-${server.id}`;
							return (
								<li
									key={server.id}
									className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border/60 px-3 py-2"
								>
									<Checkbox
										id={id}
										checked={draft.servers.includes(server.id)}
										onCheckedChange={(on) =>
											toggleServer(server.id, on === true)
										}
									/>
									<label
										htmlFor={id}
										className="min-w-0 flex-1 truncate text-sm"
									>
										{server.name}
									</label>
									<span className="font-mono text-[12px] text-muted-foreground tabular-nums">
										{server.running} running · disk {server.diskPercent ?? "–"}%
										· memory {server.memPercent ?? "–"}%
									</span>
								</li>
							);
						})}
					</ul>
				)}
				<p className="text-[13px] text-muted-foreground">
					A job waits while a server's disk or memory is at 95% or more, and
					starts once there's room.
				</p>
				<RunnerIsolationHint />
			</div>

			<FormGrid>
				<NumberField
					id="ci-per-server"
					label="Jobs per server"
					unit="at once"
					hint="More waits in the queue."
					min={1}
					value={draft.maxPerServer}
					onChange={(maxPerServer) => set({ maxPerServer })}
				/>
				<NumberField
					id="ci-total"
					label="Jobs in total"
					unit="at once"
					hint="Across every server."
					min={1}
					value={draft.maxTotal}
					onChange={(maxTotal) => set({ maxTotal })}
				/>
				<NumberField
					id="ci-cpus"
					label="CPU per runner"
					unit="cores"
					hint="For the runner and again for its Docker daemon."
					min={0.5}
					step={0.5}
					value={draft.cpus}
					onChange={(cpus) => set({ cpus })}
				/>
				<NumberField
					id="ci-memory"
					label="Memory per runner"
					unit="GB"
					hint="A job that needs more is stopped, not swapped."
					min={1}
					value={draft.memoryGb}
					onChange={(memoryGb) => set({ memoryGb })}
				/>
			</FormGrid>
		</Tile>
	);
};

const CopyButton = ({ text }: { text: string }) => {
	const [copied, setCopied] = useState(false);
	return (
		<Button
			variant="ghost"
			size="icon"
			className="size-7"
			aria-label="Copy"
			onClick={async () => {
				await navigator.clipboard.writeText(text);
				setCopied(true);
				setTimeout(() => setCopied(false), 1_500);
			}}
		>
			{copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
		</Button>
	);
};

const Setup = () => {
	const { data: grants } = api.ci.grants.useQuery();
	return (
		<Tile
			span={5}
			title="Set up a workflow"
			description="Point a job at Dokploy, then make sure the GitHub App may register runners."
		>
			<div className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/40 py-1 pr-1 pl-3">
				<code className="truncate font-mono text-[13px]">{RUNS_ON}</code>
				<CopyButton text={RUNS_ON} />
			</div>
			<p className="text-[13px] text-muted-foreground">
				Docker is there for <code>docker build</code> through a daemon only the
				job can reach. Pull requests from forks don't run unless you allow them
				for a repository below.
			</p>
			<div className="flex flex-col gap-2">
				<p className="text-sm font-medium">GitHub App permissions</p>
				<ul className="flex flex-col gap-1 text-[13px]">
					{CI_GRANTS.map((g) => (
						<li key={g.permission} className="flex flex-wrap gap-x-1.5">
							<span className="font-medium">
								{g.label} ({g.access === "write" ? "read and write" : "read"})
							</span>
							<span className="text-muted-foreground">{g.why}</span>
						</li>
					))}
					<li className="flex flex-wrap gap-x-1.5">
						<span className="font-medium">Workflow job event</span>
						<span className="text-muted-foreground">
							Hear about queued jobs
						</span>
					</li>
				</ul>
				<p className="text-[13px] text-muted-foreground">
					Apps created from now on ask for these. For an older app, open its
					settings on GitHub, add them under Permissions and events, then accept
					the change on each installation.
				</p>
			</div>
			{grants && grants.length > 0 && (
				<ul className="flex flex-col gap-1.5">
					{grants.map((g) => {
						const missing = g.missing
							? [
									...g.missing.permissions.map(
										(p) =>
											CI_GRANTS.find((c) => c.permission === p)?.label ?? p,
									),
									...(g.missing.event ? ["Workflow job event"] : []),
								]
							: [];
						return (
							<li
								key={g.githubId}
								className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/60 px-3 py-2 text-[13px]"
							>
								<span className="min-w-0 flex-1 truncate font-medium">
									{g.name}
								</span>
								{g.error ? (
									<Badge variant="orange">Couldn't check</Badge>
								) : missing.length === 0 ? (
									<Badge variant="green">Ready</Badge>
								) : (
									<span className="text-destructive">
										Missing: {missing.join(", ")}
									</span>
								)}
								{g.appUrl && missing.length > 0 && (
									<a
										href={g.appUrl}
										target="_blank"
										rel="noreferrer"
										className="inline-flex items-center gap-1 text-primary hover:underline"
									>
										Open app <ExternalLink className="size-3" />
									</a>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</Tile>
	);
};

const Repositories = () => {
	const utils = api.useUtils();
	const { data: repos } = api.ci.repos.useQuery();
	const { data: hub } = api.githubHub.overview.useQuery();
	const save = api.ci.saveRepo.useMutation({
		onSuccess: () => utils.ci.repos.invalidate(),
		onError: (error) => toast.error(error.message),
	});
	const [adding, setAdding] = useState("");

	const choices = useMemo(() => {
		const known = new Set((repos ?? []).map((r) => r.repo.toLowerCase()));
		return (hub?.accounts ?? []).flatMap((a) =>
			a.repos
				.filter((r) => !r.archived && !known.has(r.fullName.toLowerCase()))
				.map((r) => ({
					value: `${a.githubId}|${r.fullName}`,
					label: r.fullName,
				})),
		);
	}, [repos, hub]);

	return (
		<Tile
			span={12}
			title="Repositories"
			description="Per-repository rules. A repository shows up here once it runs a job, or when you add it."
			actions={
				choices.length > 0 && (
					<div className="flex items-center gap-2">
						<Select value={adding} onValueChange={setAdding}>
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
							disabled={!adding}
							isLoading={save.isPending}
							onClick={async () => {
								const [githubId, repo] = adding.split("|");
								if (!githubId || !repo) return;
								await save.mutateAsync({ repo, githubId });
								setAdding("");
							}}
						>
							<Plus className="size-4" />
							Add
						</Button>
					</div>
				)
			}
		>
			{!repos ? (
				<div className="h-16 animate-pulse rounded-lg bg-muted/40" />
			) : repos.length === 0 ? (
				<EmptyState
					icon={Workflow}
					title="No repositories yet"
					description="Add one to set its rules before its first job, or push a workflow that uses a Dokploy runner."
				/>
			) : (
				<ul className="flex flex-col divide-y divide-border/60">
					{repos.map((repo) => (
						<RepositoryRow key={repo.repo} repo={repo} />
					))}
				</ul>
			)}
		</Tile>
	);
};

const RepositoryRow = ({ repo }: { repo: Repo }) => {
	const utils = api.useUtils();
	const save = api.ci.saveRepo.useMutation({
		onSuccess: () => utils.ci.repos.invalidate(),
		onError: (error) => toast.error(error.message),
	});
	const remove = api.ci.removeRepo.useMutation({
		onSuccess: () => utils.ci.repos.invalidate(),
		onError: (error) => toast.error(error.message),
	});
	const clear = api.ci.clearCache.useMutation({
		onSuccess: (r) =>
			toast.success(
				r.busy > 0
					? "A job is using the cache right now. Try again when it ends."
					: r.removed > 0
						? "Cache cleared"
						: "There was no cache to clear",
			),
		onError: (error) => toast.error(error.message),
	});
	const [secretsOpen, setSecretsOpen] = useState(false);
	const id = repo.repo.replace(/[^a-z0-9]/gi, "-");

	return (
		<li className="flex min-w-0 flex-col gap-3 py-3 @3xl/bento:flex-row @3xl/bento:items-center">
			<div className="flex min-w-0 flex-1 flex-col">
				<a
					href={`https://github.com/${repo.repo}`}
					target="_blank"
					rel="noreferrer"
					className="truncate text-sm font-medium hover:underline"
				>
					{repo.repo}
				</a>
				<span className="text-[13px] text-muted-foreground">
					{repo.lastJobAt
						? `Last job ${formatDistanceToNow(new Date(repo.lastJobAt), { addSuffix: true })}`
						: "No jobs yet"}
					{repo.secrets.length > 0 &&
						` · ${repo.secrets.length} secret${repo.secrets.length === 1 ? "" : "s"}${
							repo.lastSyncAt
								? `, synced ${formatDistanceToNow(new Date(repo.lastSyncAt), { addSuffix: true })}`
								: ", not synced yet"
						}`}
				</span>
				{repo.lastSyncError && (
					<span className="text-[13px] text-destructive">
						{repo.lastSyncError}
					</span>
				)}
			</div>
			<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
				<label
					htmlFor={`${id}-forks`}
					className="flex items-center gap-2 text-[13px]"
				>
					<Switch
						id={`${id}-forks`}
						checked={repo.allowForks}
						disabled={save.isPending}
						onCheckedChange={(allowForks) =>
							save.mutate({ repo: repo.repo, allowForks })
						}
					/>
					Fork pull requests
				</label>
				<label
					htmlFor={`${id}-cache`}
					className="flex items-center gap-2 text-[13px]"
				>
					<Switch
						id={`${id}-cache`}
						checked={repo.noCache}
						disabled={save.isPending}
						onCheckedChange={(noCache) =>
							save.mutate({ repo: repo.repo, noCache })
						}
					/>
					Run without cache
				</label>
				<div className="flex items-center gap-1">
					<Button
						variant="outline"
						size="sm"
						onClick={() => setSecretsOpen(true)}
					>
						<KeyRound className="size-3.5" />
						Secrets
					</Button>
					<Button
						variant="outline"
						size="sm"
						isLoading={clear.isPending}
						onClick={() => clear.mutate({ repo: repo.repo })}
					>
						Clear cache
					</Button>
					<Button
						variant="ghost"
						size="icon"
						className="size-8"
						aria-label={`Forget ${repo.repo}`}
						onClick={() => remove.mutate({ repo: repo.repo })}
					>
						<Trash2 className="size-3.5" />
					</Button>
				</div>
			</div>
			<SecretsSheet
				repo={repo}
				open={secretsOpen}
				onOpenChange={setSecretsOpen}
			/>
		</li>
	);
};

const SecretsSheet = ({
	repo,
	open,
	onOpenChange,
}: {
	repo: Repo;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) => {
	const utils = api.useUtils();
	const { data: vault } = api.vault.list.useQuery(undefined, { enabled: open });
	const { data: hub } = api.githubHub.overview.useQuery(undefined, {
		enabled: open,
	});
	const [picked, setPicked] = useState(repo.secrets);
	const [githubId, setGithubId] = useState(repo.githubId ?? "");
	const save = api.ci.saveRepo.useMutation();
	const sync = api.ci.syncSecrets.useMutation();

	useEffect(() => {
		if (open) {
			setPicked(repo.secrets);
			setGithubId(repo.githubId ?? "");
		}
	}, [open, repo]);

	const connections = (hub?.accounts ?? []).filter((a) =>
		a.repos.some((r) => r.fullName.toLowerCase() === repo.repo.toLowerCase()),
	);
	const dirty =
		JSON.stringify(picked) !== JSON.stringify(repo.secrets) ||
		githubId !== (repo.githubId ?? "");

	const toggle = (secretId: string, name: string, on: boolean) =>
		setPicked(
			on
				? [...picked, { secretId, name }]
				: picked.filter((p) => p.secretId !== secretId),
		);

	const persist = async () => {
		await save.mutateAsync({
			repo: repo.repo,
			secrets: picked,
			githubId: githubId || null,
		});
		await utils.ci.repos.invalidate();
	};

	return (
		<Sheet open={open} onOpenChange={onOpenChange}>
			<SheetContent className="flex w-full flex-col gap-0 sm:max-w-md">
				<SheetHeader>
					<SheetTitle>Actions secrets</SheetTitle>
					<SheetDescription>
						Vault secrets to copy into {repo.repo}. Values are sealed to the
						repository's key before they leave this server.
					</SheetDescription>
				</SheetHeader>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4">
					{connections.length > 1 && (
						<div className="flex flex-col gap-1.5">
							<Label>GitHub connection</Label>
							<Select value={githubId} onValueChange={setGithubId}>
								<SelectTrigger>
									<SelectValue placeholder="Pick a connection" />
								</SelectTrigger>
								<SelectContent>
									{connections.map((c) => (
										<SelectItem key={c.githubId} value={c.githubId}>
											{c.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					)}
					{!vault ? (
						<Loader2 className="size-4 animate-spin text-muted-foreground" />
					) : vault.length === 0 ? (
						<p className="text-[13px] text-muted-foreground">
							The Vault has no secrets yet. Add them under Settings &gt; Vault.
						</p>
					) : (
						<ul className="flex flex-col gap-2">
							{vault.map((secret) => {
								const chosen = picked.find((p) => p.secretId === secret.id);
								const id = `secret-${secret.id}`;
								return (
									<li
										key={secret.id}
										className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 px-3 py-2"
									>
										<div className="flex min-w-0 items-center gap-2">
											<Checkbox
												id={id}
												checked={!!chosen}
												onCheckedChange={(on) =>
													toggle(secret.id, secret.name, on === true)
												}
											/>
											<label
												htmlFor={id}
												className="min-w-0 flex-1 truncate font-mono text-[13px]"
											>
												{secret.name}
											</label>
											<span className="truncate text-[12px] text-muted-foreground">
												{secret.scopeLabel}
											</span>
										</div>
										{chosen && (
											<div className="flex items-center gap-2 pl-6">
												<span className="text-[12px] text-muted-foreground">
													as
												</span>
												<Input
													aria-label={`Actions name for ${secret.name}`}
													className="h-8 font-mono text-[13px]"
													value={chosen.name}
													onChange={(event) =>
														setPicked(
															picked.map((p) =>
																p.secretId === secret.id
																	? {
																			...p,
																			name: event.target.value.toUpperCase(),
																		}
																	: p,
															),
														)
													}
												/>
											</div>
										)}
									</li>
								);
							})}
						</ul>
					)}
					<p className="text-[13px] text-muted-foreground">
						{repo.lastSyncAt
							? `Last synced ${formatDistanceToNow(new Date(repo.lastSyncAt), { addSuffix: true })}.`
							: "Not synced yet."}{" "}
						Removing a secret here leaves its copy on GitHub.
					</p>
				</div>
				<SheetFooter className="flex-row flex-wrap gap-2">
					<Button
						disabled={!dirty}
						isLoading={save.isPending}
						onClick={async () => {
							try {
								await persist();
								toast.success("Saved");
							} catch (error) {
								toast.error(errorText(error));
							}
						}}
					>
						Save
					</Button>
					<Button
						variant="outline"
						disabled={picked.length === 0}
						isLoading={sync.isPending}
						onClick={async () => {
							try {
								if (dirty) await persist();
								const result = await sync.mutateAsync({ repo: repo.repo });
								await utils.ci.repos.invalidate();
								if (result.failed.length > 0)
									toast.error(
										`${result.failed.length} didn't sync: ${result.failed[0]?.error}`,
									);
								else toast.success(`Synced ${result.synced.length}`);
							} catch (error) {
								toast.error(errorText(error));
							}
						}}
					>
						Sync now
					</Button>
				</SheetFooter>
			</SheetContent>
		</Sheet>
	);
};

const STATUS: Record<
	Job["status"],
	{
		label: string;
		variant:
			| "green"
			| "red"
			| "yellow"
			| "orange"
			| "outline"
			| "secondary"
			| "blue";
	}
> = {
	queued: { label: "Queued", variant: "secondary" },
	starting: { label: "Starting", variant: "blue" },
	waiting: { label: "Waiting for job", variant: "blue" },
	running: { label: "Running", variant: "yellow" },
	succeeded: { label: "Succeeded", variant: "green" },
	failed: { label: "Failed", variant: "red" },
	cancelled: { label: "Cancelled", variant: "outline" },
	skipped: { label: "Skipped", variant: "outline" },
	error: { label: "Error", variant: "red" },
	expired: { label: "Expired", variant: "orange" },
};

const duration = (job: Job) => {
	if (!job.startedAt) return null;
	const end = job.finishedAt ? Date.parse(job.finishedAt) : Date.now();
	const seconds = Math.max(
		0,
		Math.round((end - Date.parse(job.startedAt)) / 1000),
	);
	return seconds < 60
		? `${seconds}s`
		: `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

const RecentJobs = () => {
	const { data: jobs } = api.ci.jobs.useQuery(undefined, {
		refetchInterval: 10_000,
	});
	return (
		<Tile
			span={12}
			title="Recent jobs"
			description="The last 100 jobs that asked for a Dokploy runner."
		>
			{!jobs ? (
				<div className="h-24 animate-pulse rounded-lg bg-muted/40" />
			) : jobs.length === 0 ? (
				<EmptyState
					icon={Workflow}
					title="No jobs yet"
					description={`Add ${RUNS_ON} to a workflow job and push.`}
				/>
			) : (
				<ul className="flex flex-col divide-y divide-border/60">
					{jobs.map((job) => {
						const status = STATUS[job.status];
						const took = duration(job);
						return (
							<li
								key={job.id}
								className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2.5"
							>
								<Badge variant={status.variant} className="shrink-0">
									{job.status === "running" && (
										<Loader2 className="mr-1 animate-spin" />
									)}
									{status.label}
								</Badge>
								<div className="flex min-w-0 flex-1 basis-56 flex-col">
									<span className="truncate text-sm">
										<span className="font-medium">{job.repo}</span>
										{(job.workflow || job.name) && (
											<span className="text-muted-foreground">
												{" "}
												· {[job.workflow, job.name].filter(Boolean).join(" / ")}
											</span>
										)}
									</span>
									<span className="truncate text-[13px] text-muted-foreground">
										{[
											job.branch,
											job.targetName,
											took,
											formatDistanceToNow(new Date(job.queuedAt), {
												addSuffix: true,
											}),
										]
											.filter(Boolean)
											.join(" · ")}
									</span>
									{job.reason && (
										<span className="text-[13px] text-muted-foreground">
											{job.reason}
										</span>
									)}
								</div>
								{job.url && (
									<a
										href={job.url}
										target="_blank"
										rel="noreferrer"
										aria-label="Open on GitHub"
										className="inline-flex items-center gap-1 text-[13px] text-primary hover:underline"
									>
										GitHub <ExternalLink className="size-3" />
									</a>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</Tile>
	);
};
