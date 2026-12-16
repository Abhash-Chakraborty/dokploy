import { keepPreviousData } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	ArrowLeft,
	ExternalLink,
	FolderOpen,
	GitBranch,
	Link2,
	Loader2,
	Lock,
	Plus,
	RefreshCw,
	Rocket,
	Search,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
	HostDnsStatusRow,
	useHostDnsStatus,
} from "~/components/abhash/dns/host-dns-status";
import {
	type DeployManyResult,
	DeployResults,
	draftProblem,
	FrameworkIcon,
	initialDrafts,
	isMultiUnit,
	ScanSkeleton,
	ScanSummary,
	toServiceInput,
	type UnitDraft,
	UnitList,
} from "~/components/abhash/github/repo-units";
import { SecretPicker } from "~/components/abhash/vault/secret-picker";
import { useLocalServerOption } from "~/components/dashboard/project/use-local-server-option";
import { AddBitbucketProvider } from "~/components/dashboard/settings/git/bitbucket/add-bitbucket-provider";
import { AddGiteaProvider } from "~/components/dashboard/settings/git/gitea/add-gitea-provider";
import { AddGithubProvider } from "~/components/dashboard/settings/git/github/add-github-provider";
import { AddGitlabProvider } from "~/components/dashboard/settings/git/gitlab/add-gitlab-provider";
import {
	BitbucketIcon,
	GiteaIcon,
	GithubIcon,
	GitlabIcon,
} from "~/components/icons/data-tools-icons";
import { AlertBlock } from "~/components/shared/alert-block";
import { EmptyState } from "~/components/shared/layout";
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
import { Skeleton } from "~/components/ui/skeleton";
import { Textarea } from "~/components/ui/textarea";
import { usePermissions } from "~/hooks/use-permissions";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { useDebounce } from "~/utils/hooks/use-debounce";

type Overview = RouterOutputs["githubHub"]["overview"];
type Account = Overview["accounts"][number];
export type Repo = Account["repos"][number];

const ALL = "\u0000all";
const NEW_PROJECT = "\u0000new";
const HOST = "\u0000host";

const ago = (iso: string | null) => {
	if (!iso) return null;
	const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
	if (minutes < 60) return `${Math.max(minutes, 1)} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours} h ago`;
	return `${Math.round(hours / 24)} days ago`;
};

const serviceUrl = (d: Overview["deployed"][string][number]) =>
	`/dashboard/project/${d.projectId}/environment/${d.environmentId}/services/${d.type}/${d.id}`;

const deployLink = (fullName: string) =>
	`${window.location.origin}/dashboard/repositories?deploy=${fullName}`;

const copyDeployLink = async (fullName: string) => {
	try {
		await navigator.clipboard.writeText(deployLink(fullName));
		toast.success("Deploy link copied");
	} catch {
		toast.error("Couldn't copy the link");
	}
};

export type DeployRequest = { repo: string; branch?: string };

export function GithubHub({
	request,
	onRequestDone,
}: {
	request?: DeployRequest;
	onRequestDone?: () => void;
}) {
	const utils = api.useUtils();
	const { data, isLoading, isFetching } = api.githubHub.overview.useQuery(
		undefined,
		{ staleTime: 60_000 },
	);
	const [account, setAccount] = useState(ALL);
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState<{
		repo: Repo;
		branch?: string;
	} | null>(null);
	const [pending, setPending] = useState<DeployRequest | null>(null);

	useEffect(() => {
		if (!request) return;
		setPending(request);
		onRequestDone?.();
	}, [request, onRequestDone]);

	const pendingRepo = useMemo(() => {
		const target = pending?.repo.trim().toLowerCase();
		return data?.accounts
			.flatMap((a) => a.repos)
			.find((r) => r.fullName.toLowerCase() === target);
	}, [pending, data]);

	useEffect(() => {
		if (!pending || !pendingRepo) return;
		setSelected({ repo: pendingRepo, branch: pending.branch });
		setPending(null);
	}, [pending, pendingRepo]);

	useEffect(() => {
		if (account !== ALL && !data?.accounts.some((a) => a.githubId === account))
			setAccount(ALL);
	}, [account, data]);

	const repos = useMemo(() => {
		const q = query.trim().toLowerCase();
		return (data?.accounts ?? [])
			.filter((a) => account === ALL || a.githubId === account)
			.flatMap((a) => a.repos)
			.filter((r) => !r.archived)
			.filter(
				(r) =>
					!q ||
					r.fullName.toLowerCase().includes(q) ||
					r.description?.toLowerCase().includes(q),
			)
			.sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""));
	}, [data, account, query]);

	const refresh = () =>
		utils.githubHub.overview
			.fetch({ refresh: true })
			.then((fresh) => utils.githubHub.overview.setData(undefined, fresh));

	if (isLoading)
		return (
			<div className="flex h-40 items-center justify-center text-muted-foreground">
				<Loader2 className="size-5 animate-spin" />
			</div>
		);

	const missingNotice = pending && !pendingRepo && (
		<AlertBlock type="warning">
			No connected GitHub installation can see {pending.repo}. Give the GitHub
			App access to that repository, then refresh.
		</AlertBlock>
	);

	if (!data || data.accounts.length === 0)
		return (
			<div className="flex flex-col gap-6">
				{missingNotice}
				<ConnectProviders />
			</div>
		);

	const installable = data.accounts.find((a) => a.appUrl);

	return (
		<div className="flex flex-col gap-6">
			{missingNotice}
			<div className="flex flex-wrap items-center gap-2">
				<AccountPill
					active={account === ALL}
					onClick={() => setAccount(ALL)}
					label="All"
					count={data.accounts.reduce((n, a) => n + a.repos.length, 0)}
				/>
				{data.accounts.map((a) => (
					<AccountPill
						key={a.githubId}
						active={account === a.githubId}
						onClick={() => setAccount(a.githubId)}
						label={a.login}
						avatar={a.avatarUrl}
						count={a.repos.length}
						error={a.error}
					/>
				))}
				{installable && (
					<Button variant="ghost" size="sm" className="rounded-full" asChild>
						<a
							href={`${installable.appUrl}/installations/new?state=gh_setup:${installable.githubId}`}
							target="_blank"
							rel="noreferrer"
						>
							<Plus className="size-4" />
							Install on another organization
						</a>
					</Button>
				)}
			</div>

			<div className="flex items-center gap-2">
				<div className="relative flex-1">
					<Search className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-3 z-10 size-4 text-muted-foreground" />
					<Input
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Search repositories"
						className="pl-9"
						aria-label="Search repositories"
					/>
				</div>
				<Button
					variant="outline"
					size="icon"
					onClick={refresh}
					disabled={isFetching}
					aria-label="Refresh from GitHub"
				>
					<RefreshCw className={cn("size-4", isFetching && "animate-spin")} />
				</Button>
			</div>

			{repos.length === 0 ? (
				<EmptyState
					icon={Search}
					title={query ? "No repository matches" : "No repositories yet"}
					description={
						query
							? "Try part of the name, or pick All."
							: "The GitHub App can't see any repository here. Give it access on GitHub, then refresh."
					}
				/>
			) : (
				<ul className="divide-y overflow-hidden rounded-2xl border bg-card">
					{repos.map((repo) => {
						const deployed = data.deployed[repo.fullName.toLowerCase()] ?? [];
						return (
							<li
								key={`${repo.githubId}:${repo.fullName}`}
								className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center"
							>
								<div className="min-w-0 flex-1">
									<div className="flex min-w-0 items-center gap-2">
										<span className="truncate font-medium">
											<span className="text-muted-foreground">
												{repo.owner}/
											</span>
											{repo.name}
										</span>
										{repo.private && (
											<Lock
												className="size-3.5 shrink-0 text-muted-foreground"
												aria-label="Private"
											/>
										)}
									</div>
									<div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
										{repo.language && <span>{repo.language}</span>}
										<span className="inline-flex items-center gap-1">
											<GitBranch className="size-3" />
											{repo.defaultBranch}
										</span>
										{repo.pushedAt && <span>Pushed {ago(repo.pushedAt)}</span>}
										{deployed.map((d) => (
											<Link
												key={d.id}
												to={serviceUrl(d)}
												className="inline-flex items-center gap-1 text-foreground hover:underline"
											>
												<Rocket className="size-3" />
												{d.name}
											</Link>
										))}
									</div>
								</div>
								<div className="flex shrink-0 items-center gap-2">
									<Button variant="ghost" size="icon-sm" asChild>
										<a
											href={repo.htmlUrl}
											target="_blank"
											rel="noreferrer"
											aria-label={`Open ${repo.fullName} on GitHub`}
										>
											<ExternalLink className="size-4" />
										</a>
									</Button>
									<Button
										variant="ghost"
										size="icon-sm"
										onClick={() => copyDeployLink(repo.fullName)}
										aria-label={`Copy deploy link for ${repo.fullName}`}
										title="Copy deploy link"
									>
										<Link2 className="size-4" />
									</Button>
									<Button
										size="sm"
										variant={deployed.length ? "outline" : "default"}
										onClick={() => setSelected({ repo })}
									>
										{deployed.length ? "Deploy again" : "Deploy"}
									</Button>
								</div>
							</li>
						);
					})}
				</ul>
			)}

			<DeploySheet
				repo={selected?.repo ?? null}
				initialBranch={selected?.branch}
				onClose={() => setSelected(null)}
			/>
			<ConnectProviders compact />
		</div>
	);
}

function AccountPill({
	active,
	onClick,
	label,
	avatar,
	count,
	error,
}: {
	active: boolean;
	onClick: () => void;
	label: string;
	avatar?: string | null;
	count: number;
	error?: string | null;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			title={error ?? undefined}
			className={cn(
				"inline-flex h-8 items-center gap-2 rounded-full border px-3 text-sm transition-colors",
				active
					? "border-foreground bg-foreground text-background"
					: "hover:bg-muted",
				error && "border-destructive/50",
			)}
		>
			{avatar && <img src={avatar} alt="" className="size-4 rounded-full" />}
			{label}
			<span
				className={cn(
					"text-xs",
					active ? "opacity-70" : "text-muted-foreground",
				)}
			>
				{error ? "!" : count}
			</span>
		</button>
	);
}

const BUILT_WITH = {
	dockerfile: "built from its Dockerfile",
	railpack: "built with Railpack",
	nixpacks: "built with Nixpacks",
} as const;

export function DeploySheet({
	repo,
	initialBranch,
	presetProjectId,
	presetEnvironmentId,
	onClose,
}: {
	repo: Repo | null;
	initialBranch?: string;
	presetProjectId?: string;
	presetEnvironmentId?: string;
	onClose: () => void;
}) {
	const [shown, setShown] = useState(repo);
	useEffect(() => {
		if (repo) setShown(repo);
	}, [repo]);
	return (
		<Sheet open={!!repo} onOpenChange={(open) => !open && onClose()}>
			{shown && (
				<DeployForm
					repo={shown}
					open={!!repo}
					initialBranch={initialBranch}
					presetProjectId={presetProjectId}
					presetEnvironmentId={presetEnvironmentId}
					onClose={onClose}
				/>
			)}
		</Sheet>
	);
}

export function DeployForm({
	repo,
	open,
	initialBranch,
	presetProjectId,
	presetEnvironmentId,
	onClose,
	onBack,
}: {
	repo: Repo;
	open: boolean;
	initialBranch?: string;
	presetProjectId?: string;
	presetEnvironmentId?: string;
	onClose: () => void;
	onBack?: () => void;
}) {
	const navigate = useNavigate();
	const utils = api.useUtils();
	// Only projects this person may add services to, and a new project only
	// with the organization's project create right.
	const { data: projects } = api.serviceScope.createTargets.useQuery(
		undefined,
		{ enabled: open },
	);
	const { data: permissions } = usePermissions();
	const canCreateProject = !!permissions?.project.create;
	const showLocalOption = useLocalServerOption();
	const { data: servers } = api.server.withSSHKey.useQuery(undefined, {
		enabled: open,
	});
	const [branch, setBranch] = useState(initialBranch || repo.defaultBranch);
	const [name, setName] = useState("");
	const [projectId, setProjectId] = useState(presetProjectId ?? NEW_PROJECT);
	const [environmentId, setEnvironmentId] = useState(presetEnvironmentId ?? "");
	const [serverId, setServerId] = useState(HOST);
	const [kind, setKind] = useState<"application" | "compose">("application");
	const [buildType, setBuildType] = useState<
		"dockerfile" | "railpack" | "nixpacks"
	>("railpack");
	const [env, setEnv] = useState("");
	const [envTouched, setEnvTouched] = useState(false);
	const [host, setHost] = useState("");
	const [port, setPort] = useState("");
	const [https, setHttps] = useState(true);
	const [deployNow, setDeployNow] = useState(true);
	const [drafts, setDrafts] = useState<Record<string, UnitDraft>>({});
	const [results, setResults] = useState<DeployManyResult | null>(null);

	useEffect(() => {
		if (!open) return;
		setBranch(initialBranch || repo.defaultBranch);
		setName(repo.name);
		setProjectId(presetProjectId ?? NEW_PROJECT);
		setEnvironmentId(presetEnvironmentId ?? "");
		setServerId(HOST);
		setEnv("");
		setEnvTouched(false);
		setHost("");
		setPort("");
		setHttps(true);
		setDeployNow(true);
		setResults(null);
	}, [open, repo, initialBranch, presetProjectId, presetEnvironmentId]);

	const environments =
		projects?.find((p) => p.projectId === projectId)?.environments ?? [];
	const pickProject = (id: string) => {
		setProjectId(id);
		const envs = projects?.find((p) => p.projectId === id)?.environments ?? [];
		setEnvironmentId(
			(envs.find((e) => e.isDefault) ?? envs[0])?.environmentId ?? "",
		);
	};

	useEffect(() => {
		if (!open || !permissions || canCreateProject) return;
		if (projectId !== NEW_PROJECT || !projects?.[0]) return;
		pickProject(projects[0].projectId);
	});
	useEffect(() => {
		if (!open || showLocalOption || serverId !== HOST || !servers?.[0]) return;
		setServerId(servers[0].serverId);
	});

	const settledBranch = useDebounce(branch, 400);
	const repoKey = {
		githubId: repo.githubId,
		owner: repo.owner,
		repo: repo.name,
		branch: settledBranch || repo.defaultBranch,
	};
	const scan = api.githubHub.scan.useQuery(repoKey, {
		enabled: open && !!settledBranch,
		retry: false,
		staleTime: 60_000,
		placeholderData: keepPreviousData,
	});
	const multi = isMultiUnit(scan.data);
	const detect = api.githubHub.detect.useQuery(repoKey, {
		enabled: open && !!settledBranch && !multi,
		retry: false,
	});
	const scanning = scan.isLoading;

	useEffect(() => {
		if (scan.data) setDrafts(initialDrafts(scan.data));
	}, [scan.data]);

	const rescan = () =>
		utils.githubHub.scan
			.fetch({ ...repoKey, refresh: true })
			.then((fresh) => utils.githubHub.scan.setData(repoKey, fresh));

	useEffect(() => {
		if (!detect.data) return;
		setKind(detect.data.kind);
		setBuildType(detect.data.buildType);
		if (detect.data.port) setPort(String(detect.data.port));
	}, [detect.data]);

	useEffect(() => {
		if (!detect.data || envTouched) return;
		setEnv(detect.data.envKeys.map((key) => `${key}=`).join("\n"));
	}, [detect.data, envTouched]);

	const portNumber = port ? Number(port) : 3000;
	const dns = useHostDnsStatus({
		host,
		enabled: open && !multi && kind === "application",
		serverId: serverId === HOST ? null : serverId,
	});
	const domainValid =
		!host.trim() ||
		(Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535);

	const deploy = api.githubHub.deploy.useMutation({
		onSuccess: async (result) => {
			toast.success(result.deployed ? `Deploying ${name}` : `Created ${name}`);
			await utils.githubHub.overview.invalidate();
			onClose();
			if (result.projectId)
				navigate({
					to: `/dashboard/project/${result.projectId}/environment/${result.environmentId}/services/${result.type}/${result.id}`,
					search: {
						tab: result.deployed ? "deployments" : "general",
					} as never,
				});
		},
		onError: (error) => toast.error(error.message),
	});

	const deployMany = api.githubHub.deployMany.useMutation({
		onSuccess: async (result) => {
			const failed = result.services.filter((s) => s.error).length;
			const done = result.services.length - failed;
			if (failed)
				toast.error(
					`${failed} of ${result.services.length} services didn't go through`,
				);
			else
				toast.success(
					deployNow ? `Deploying ${done} services` : `Created ${done} services`,
				);
			setResults(result);
			await Promise.all([
				utils.githubHub.overview.invalidate(),
				utils.project.all.invalidate(),
			]);
		},
		onError: (error) => toast.error(error.message),
	});

	const target = {
		projectId: projectId === NEW_PROJECT ? undefined : projectId,
		projectName: projectId === NEW_PROJECT ? repo.name : undefined,
		environmentId:
			projectId === NEW_PROJECT ? undefined : environmentId || undefined,
		serverId: serverId === HOST ? null : serverId,
	};

	const submit = () => {
		deploy.mutate({
			githubId: repo.githubId,
			owner: repo.owner,
			repo: repo.name,
			branch,
			kind,
			buildType,
			composePath: detect.data?.composePath,
			name,
			...target,
			env: env.trim() ? env : undefined,
			domain:
				kind === "application" && host.trim()
					? {
							host: host.trim(),
							port: portNumber,
							https,
							createDnsRecord: dns.request,
						}
					: undefined,
			deployNow,
		});
	};

	const picked = (scan.data?.units ?? []).filter(
		(u) => u.kind !== "library" && drafts[u.id]?.selected,
	);
	const problem = picked
		.map((u) => {
			const draft = drafts[u.id];
			return draft ? draftProblem(u, draft) : null;
		})
		.find(Boolean);

	const submitMany = () => {
		deployMany.mutate({
			githubId: repo.githubId,
			owner: repo.owner,
			repo: repo.name,
			branch,
			...target,
			deployNow,
			services: picked.flatMap((u) => {
				const draft = drafts[u.id];
				return draft ? [toServiceInput(u, draft)] : [];
			}),
		});
	};

	const updateDraft = (id: string, patch: Partial<UnitDraft>) =>
		setDrafts((all) => {
			const current = all[id];
			return current ? { ...all, [id]: { ...current, ...patch } } : all;
		});

	const targetFields = (
		<>
			<Field label="Branch">
				<Input value={branch} onChange={(e) => setBranch(e.target.value)} />
			</Field>
			<Field label="Project">
				<Select value={projectId} onValueChange={pickProject}>
					<SelectTrigger>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{canCreateProject && (
							<SelectItem value={NEW_PROJECT}>
								New project “{repo.name}”
							</SelectItem>
						)}
						{projects?.map((p) => (
							<SelectItem key={p.projectId} value={p.projectId}>
								{p.name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</Field>
			{projectId !== NEW_PROJECT && environments.length > 0 && (
				<Field label="Environment">
					<Select value={environmentId} onValueChange={setEnvironmentId}>
						<SelectTrigger>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{environments.map((e) => (
								<SelectItem key={e.environmentId} value={e.environmentId}>
									{e.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</Field>
			)}
			<Field label="Server">
				<Select value={serverId} onValueChange={setServerId}>
					<SelectTrigger>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{showLocalOption && (
							<SelectItem value={HOST}>This server</SelectItem>
						)}
						{servers?.map((s) => (
							<SelectItem key={s.serverId} value={s.serverId}>
								{s.name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</Field>
		</>
	);

	const header = (
		<SheetHeader>
			<SheetTitle className="flex items-center gap-2 truncate">
				{onBack && (
					<Button
						variant="ghost"
						size="icon-sm"
						onClick={onBack}
						aria-label="Pick another repository"
					>
						<ArrowLeft className="size-4" />
					</Button>
				)}
				<span className="truncate">Deploy {repo.fullName}</span>
			</SheetTitle>
			<SheetDescription>
				{multi
					? "Tick what to run. Each service redeploys when a push touches its files."
					: "It redeploys on every push to the branch you pick."}
			</SheetDescription>
		</SheetHeader>
	);

	if (results)
		return (
			<SheetContent className="flex w-full flex-col gap-0 sm:max-w-2xl">
				<SheetHeader>
					<SheetTitle className="truncate">{repo.fullName}</SheetTitle>
					<SheetDescription>
						{results.services.every((s) => !s.error)
							? "Everything is in place."
							: "Some services need another look. The rest went through."}
					</SheetDescription>
				</SheetHeader>
				<div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 py-2">
					<DeployResults result={results} />
				</div>
				<SheetFooter className="gap-2 sm:flex-row">
					<Button variant="outline" className="flex-1" onClick={onClose}>
						Close
					</Button>
					{results.projectId && (
						<Button
							className="flex-1"
							onClick={() => {
								onClose();
								navigate({
									to: `/dashboard/project/${results.projectId}/environment/${results.environmentId}`,
								});
							}}
						>
							<FolderOpen className="size-4" />
							Open project
						</Button>
					)}
				</SheetFooter>
			</SheetContent>
		);

	if (scanning)
		return (
			<SheetContent className="flex w-full flex-col gap-0 sm:max-w-md">
				{header}
				<div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 py-2">
					<p className="text-muted-foreground text-sm">
						Reading the repository's files
					</p>
					<ScanSkeleton />
				</div>
			</SheetContent>
		);

	if (multi && scan.data)
		return (
			<SheetContent className="flex w-full flex-col gap-0 sm:max-w-2xl">
				{header}
				<div className="flex flex-1 flex-col gap-5 overflow-y-auto px-4 py-2">
					<ScanSummary
						scan={scan.data}
						refreshing={scan.isFetching}
						onRefresh={rescan}
					/>
					<div className="grid gap-4 sm:grid-cols-2">{targetFields}</div>
					<UnitList
						scan={scan.data}
						drafts={drafts}
						onChange={updateDraft}
						serverId={serverId === HOST ? null : serverId}
					/>
				</div>
				<SheetFooter className="gap-3">
					{problem && <p className="text-destructive text-xs">{problem}</p>}
					<Label className="flex items-center gap-2 font-normal">
						<Checkbox
							checked={deployNow}
							onCheckedChange={(v) => setDeployNow(v === true)}
						/>
						Deploy now, one after another
					</Label>
					<Button
						onClick={submitMany}
						disabled={
							picked.length === 0 ||
							!!problem ||
							!branch ||
							deployMany.isPending ||
							(projectId !== NEW_PROJECT && !environmentId)
						}
						className="w-full"
					>
						{deployMany.isPending ? (
							<Loader2 className="size-4 animate-spin" />
						) : deployNow ? (
							<Rocket className="size-4" />
						) : (
							<Plus className="size-4" />
						)}
						{picked.length === 0
							? "Tick a service to deploy"
							: `${deployNow ? "Deploy" : "Create"} ${picked.length} ${picked.length === 1 ? "service" : "services"}`}
					</Button>
				</SheetFooter>
			</SheetContent>
		);

	return (
		<SheetContent className="flex w-full flex-col gap-0 sm:max-w-md">
			{header}
			<div className="flex flex-1 flex-col gap-5 overflow-y-auto px-4 py-2">
				<div className="rounded-xl border bg-muted/40 p-3 text-sm">
					{detect.isFetching ? (
						<div className="flex flex-col gap-2" aria-busy="true">
							<Skeleton className="h-4 w-2/3" />
							<Skeleton className="h-3 w-5/6" />
						</div>
					) : detect.data ? (
						<div className="flex flex-col gap-1">
							{detect.data.framework && kind === "application" && (
								<span className="inline-flex items-center gap-2 font-medium">
									<FrameworkIcon slug={detect.data.framework.icon} />
									{detect.data.framework.name} · {BUILT_WITH[buildType]}
								</span>
							)}
							<span
								className={cn(
									detect.data.framework &&
										kind === "application" &&
										"text-muted-foreground",
								)}
							>
								{detect.data.reason}
							</span>
						</div>
					) : (
						<span className="text-muted-foreground">
							Couldn't read the branch. Check its name.
						</span>
					)}
				</div>
				<Field label="Name">
					<Input value={name} onChange={(e) => setName(e.target.value)} />
				</Field>
				<Field label="Runs as">
					<Select
						value={kind === "compose" ? "compose" : buildType}
						onValueChange={(v) => {
							if (v === "compose") setKind("compose");
							else {
								setKind("application");
								setBuildType(v as typeof buildType);
							}
						}}
					>
						<SelectTrigger>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="dockerfile">
								App from its Dockerfile
							</SelectItem>
							<SelectItem value="railpack">
								App, stack detected by Railpack
							</SelectItem>
							<SelectItem value="nixpacks">
								App, stack detected by Nixpacks
							</SelectItem>
							<SelectItem value="compose" disabled={!detect.data?.composePath}>
								Docker Compose stack
							</SelectItem>
						</SelectContent>
					</Select>
				</Field>
				{targetFields}
				<div className="flex flex-col gap-2">
					<div className="flex items-center justify-between gap-2">
						<Label htmlFor="deploy-env">Environment variables</Label>
						<SecretPicker
							label="Insert Vault secret"
							projectId={projectId === NEW_PROJECT ? undefined : projectId}
							environmentId={
								projectId === NEW_PROJECT ? undefined : environmentId
							}
							currentEnv={env}
							onImport={(next) => {
								setEnv(next);
								setEnvTouched(true);
							}}
						/>
					</div>
					<Textarea
						id="deploy-env"
						value={env}
						rows={5}
						spellCheck={false}
						placeholder={"DATABASE_URL=\nPORT=3000"}
						className="font-mono text-xs"
						onChange={(e) => {
							setEnv(e.target.value);
							setEnvTouched(true);
						}}
					/>
					{detect.data && detect.data.envKeys.length > 0 && (
						<p className="text-muted-foreground text-xs">
							Keys from the repository's .env example. Fill in the values.
						</p>
					)}
				</div>
				{kind === "application" && (
					<div className="flex flex-col gap-2">
						<Label htmlFor="deploy-host">Domain</Label>
						<div className="flex gap-2">
							<Input
								id="deploy-host"
								value={host}
								placeholder="app.example.com"
								className="min-w-0 flex-1"
								onChange={(e) => setHost(e.target.value)}
							/>
							<Input
								aria-label="Container port"
								inputMode="numeric"
								value={port}
								placeholder="3000"
								className="w-20"
								onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))}
							/>
						</div>
						<HostDnsStatusRow
							status={dns.status}
							checking={dns.checking}
							choice={dns.choice}
							onChoiceChange={dns.setChoice}
						/>
						{host.trim() && (
							<Label className="flex items-center gap-2 font-normal">
								<Checkbox
									checked={https}
									onCheckedChange={(v) => setHttps(v === true)}
								/>
								HTTPS with a Let's Encrypt certificate
							</Label>
						)}
						<p className="text-muted-foreground text-xs">
							Optional. The port is the one the app listens on
							{detect.data?.port ? ", read from the Dockerfile" : ""}.
						</p>
					</div>
				)}
			</div>
			<SheetFooter className="gap-3">
				<Label className="flex items-center gap-2 font-normal">
					<Checkbox
						checked={deployNow}
						onCheckedChange={(v) => setDeployNow(v === true)}
					/>
					Deploy now
				</Label>
				<Button
					onClick={submit}
					disabled={
						!name ||
						!branch ||
						deploy.isPending ||
						!domainValid ||
						(projectId !== NEW_PROJECT && !environmentId)
					}
					className="w-full"
				>
					{deploy.isPending ? (
						<Loader2 className="size-4 animate-spin" />
					) : deployNow ? (
						<Rocket className="size-4" />
					) : (
						<Plus className="size-4" />
					)}
					{deployNow ? "Deploy" : "Create service"}
				</Button>
			</SheetFooter>
		</SheetContent>
	);
}

function Field({
	label,
	children,
}: {
	label: string;
	children: React.ReactNode;
}) {
	return (
		<div className="flex flex-col gap-2">
			<Label>{label}</Label>
			{children}
		</div>
	);
}

const OTHERS = [
	{
		name: "GitLab",
		icon: GitlabIcon,
		note: "gitlab.com or your own instance.",
		Dialog: AddGitlabProvider,
	},
	{
		name: "Bitbucket",
		icon: BitbucketIcon,
		note: "Bitbucket Cloud workspaces.",
		Dialog: AddBitbucketProvider,
	},
	{
		name: "Gitea",
		icon: GiteaIcon,
		note: "Gitea or Forgejo, self-hosted.",
		Dialog: AddGiteaProvider,
	},
];

function ConnectProviders({ compact = false }: { compact?: boolean }) {
	return (
		<div className="flex flex-col gap-3">
			{compact && (
				<h2 className="font-medium text-muted-foreground text-sm">
					Connect another provider
				</h2>
			)}
			<div
				className={cn(
					"grid grid-cols-1 gap-3 md:grid-cols-2",
					compact ? "xl:grid-cols-4" : "xl:grid-cols-3",
				)}
			>
				{!compact && (
					<div className="relative flex flex-col gap-4 overflow-hidden rounded-2xl border border-primary/40 bg-primary/5 p-5 md:col-span-2 xl:row-span-3">
						<div className="flex items-center gap-3">
							<span className="flex size-10 items-center justify-center rounded-xl bg-foreground text-background">
								<GithubIcon className="size-5 fill-current" />
							</span>
							<div>
								<div className="flex items-center gap-2 font-medium">
									GitHub
									<Badge className="rounded-full">Recommended</Badge>
								</div>
								<p className="text-muted-foreground text-sm">
									Push to deploy, preview deployments, CI runners and commit
									statuses.
								</p>
							</div>
						</div>
						<ol className="flex flex-col gap-2 text-sm">
							<li className="flex gap-2">
								<span className="text-muted-foreground">1</span>
								Create the app under your organization (or your personal
								account), and share it with your team.
							</li>
							<li className="flex gap-2">
								<span className="text-muted-foreground">2</span>
								Pick the repositories it may read, or all of them.
							</li>
							<li className="flex gap-2">
								<span className="text-muted-foreground">3</span>
								Every repository shows up here, ready to deploy.
							</li>
						</ol>
						<div className="mt-auto flex flex-wrap gap-2">
							<AddGithubProvider
								defaultOrganization
								trigger={
									<Button>
										<GithubIcon className="size-4 fill-current" />
										Connect an organization
									</Button>
								}
							/>
							<AddGithubProvider
								trigger={<Button variant="ghost">Personal account</Button>}
							/>
						</div>
					</div>
				)}
				{OTHERS.map(({ name, icon: Icon, note, Dialog }) => (
					<div
						key={name}
						className="flex items-center gap-3 rounded-2xl border bg-card p-4"
					>
						<div className="flex min-w-0 flex-1 items-center gap-3">
							<span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted">
								<Icon className="size-4" />
							</span>
							<div className="min-w-0">
								<div className="font-medium text-sm">{name}</div>
								<p className="truncate text-muted-foreground text-xs">{note}</p>
							</div>
						</div>
						<Dialog
							trigger={
								<Button variant="outline" size="sm">
									<Plus className="size-4" />
									Connect
								</Button>
							}
						/>
					</div>
				))}
				{compact && (
					<div className="flex items-center gap-3 rounded-2xl border bg-card p-4">
						<span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted">
							<GithubIcon className="size-4 fill-current" />
						</span>
						<div className="min-w-0 flex-1">
							<div className="font-medium text-sm">GitHub</div>
							<p className="truncate text-muted-foreground text-xs">
								Another app or organization.
							</p>
						</div>
						<AddGithubProvider
							defaultOrganization
							trigger={
								<Button variant="outline" size="sm">
									<Plus className="size-4" />
									Connect
								</Button>
							}
						/>
					</div>
				)}
			</div>
			{!compact && (
				<p className="text-muted-foreground text-xs">
					Repositories from GitLab, Bitbucket and Gitea deploy from a service's
					Source tab once connected. All connections live in{" "}
					<Link to="/dashboard/settings/git-providers" className="underline">
						Settings, Git providers
					</Link>
					.
				</p>
			)}
		</div>
	);
}
