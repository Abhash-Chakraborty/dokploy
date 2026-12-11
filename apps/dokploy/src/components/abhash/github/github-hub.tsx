import { Link, useNavigate } from "@tanstack/react-router";
import {
	ExternalLink,
	GitBranch,
	Loader2,
	Lock,
	Plus,
	RefreshCw,
	Rocket,
	Search,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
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
import { EmptyState } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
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
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";

type Overview = RouterOutputs["githubHub"]["overview"];
type Account = Overview["accounts"][number];
type Repo = Account["repos"][number];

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

export function GithubHub() {
	const utils = api.useUtils();
	const { data, isLoading, isFetching } = api.githubHub.overview.useQuery(
		undefined,
		{ staleTime: 60_000 },
	);
	const [account, setAccount] = useState(ALL);
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState<Repo | null>(null);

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

	if (!data || data.accounts.length === 0) return <ConnectProviders />;

	const installable = data.accounts.find((a) => a.appUrl);

	return (
		<div className="flex flex-col gap-6">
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
										size="sm"
										variant={deployed.length ? "outline" : "default"}
										onClick={() => setSelected(repo)}
									>
										{deployed.length ? "Deploy again" : "Deploy"}
									</Button>
								</div>
							</li>
						);
					})}
				</ul>
			)}

			<DeploySheet repo={selected} onClose={() => setSelected(null)} />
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

function DeploySheet({
	repo,
	onClose,
}: {
	repo: Repo | null;
	onClose: () => void;
}) {
	const navigate = useNavigate();
	const utils = api.useUtils();
	const { data: projects } = api.project.all.useQuery(undefined, {
		enabled: !!repo,
	});
	const { data: servers } = api.server.withSSHKey.useQuery(undefined, {
		enabled: !!repo,
	});
	const [branch, setBranch] = useState("");
	const [name, setName] = useState("");
	const [projectId, setProjectId] = useState(NEW_PROJECT);
	const [serverId, setServerId] = useState(HOST);
	const [kind, setKind] = useState<"application" | "compose">("application");
	const [buildType, setBuildType] = useState<
		"dockerfile" | "railpack" | "nixpacks"
	>("railpack");

	useEffect(() => {
		if (!repo) return;
		setBranch(repo.defaultBranch);
		setName(repo.name);
		setProjectId(NEW_PROJECT);
		setServerId(HOST);
	}, [repo]);

	const detect = api.githubHub.detect.useQuery(
		{
			githubId: repo?.githubId ?? "",
			owner: repo?.owner ?? "",
			repo: repo?.name ?? "",
			branch: branch || repo?.defaultBranch || "main",
		},
		{ enabled: !!repo && !!branch, retry: false },
	);

	useEffect(() => {
		if (!detect.data) return;
		setKind(detect.data.kind);
		setBuildType(detect.data.buildType);
	}, [detect.data]);

	const deploy = api.githubHub.deploy.useMutation({
		onSuccess: async (result) => {
			toast.success(`Deploying ${name}`);
			await utils.githubHub.overview.invalidate();
			onClose();
			if (result.projectId)
				navigate({
					to: `/dashboard/project/${result.projectId}/environment/${result.environmentId}/services/${result.type}/${result.id}`,
					search: { tab: "deployments" } as never,
				});
		},
		onError: (error) => toast.error(error.message),
	});

	const submit = () => {
		if (!repo) return;
		deploy.mutate({
			githubId: repo.githubId,
			owner: repo.owner,
			repo: repo.name,
			branch,
			kind,
			buildType,
			composePath: detect.data?.composePath,
			name,
			projectId: projectId === NEW_PROJECT ? undefined : projectId,
			projectName: projectId === NEW_PROJECT ? repo.name : undefined,
			serverId: serverId === HOST ? null : serverId,
		});
	};

	return (
		<Sheet open={!!repo} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="flex w-full flex-col gap-0 sm:max-w-md">
				<SheetHeader>
					<SheetTitle className="truncate">Deploy {repo?.fullName}</SheetTitle>
					<SheetDescription>
						It redeploys on every push to the branch you pick.
					</SheetDescription>
				</SheetHeader>
				<div className="flex flex-1 flex-col gap-5 overflow-y-auto px-4 py-2">
					<div className="rounded-xl border bg-muted/40 p-3 text-sm">
						{detect.isFetching ? (
							<span className="inline-flex items-center gap-2 text-muted-foreground">
								<Loader2 className="size-4 animate-spin" />
								Looking at the repository
							</span>
						) : detect.data ? (
							<span>{detect.data.reason}</span>
						) : (
							<span className="text-muted-foreground">
								Couldn't read the branch. Check its name.
							</span>
						)}
					</div>
					<Field label="Name">
						<Input value={name} onChange={(e) => setName(e.target.value)} />
					</Field>
					<Field label="Branch">
						<Input value={branch} onChange={(e) => setBranch(e.target.value)} />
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
								<SelectItem
									value="compose"
									disabled={!detect.data?.composePath}
								>
									Docker Compose stack
								</SelectItem>
							</SelectContent>
						</Select>
					</Field>
					<Field label="Project">
						<Select value={projectId} onValueChange={setProjectId}>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={NEW_PROJECT}>
									New project “{repo?.name}”
								</SelectItem>
								{projects?.map((p) => (
									<SelectItem key={p.projectId} value={p.projectId}>
										{p.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>
					<Field label="Server">
						<Select value={serverId} onValueChange={setServerId}>
							<SelectTrigger>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={HOST}>This server</SelectItem>
								{servers?.map((s) => (
									<SelectItem key={s.serverId} value={s.serverId}>
										{s.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>
				</div>
				<SheetFooter>
					<Button
						onClick={submit}
						disabled={!name || !branch || deploy.isPending}
						className="w-full"
					>
						{deploy.isPending ? (
							<Loader2 className="size-4 animate-spin" />
						) : (
							<Rocket className="size-4" />
						)}
						Deploy
					</Button>
				</SheetFooter>
			</SheetContent>
		</Sheet>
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
								account).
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
