import { Link } from "@tanstack/react-router";
import { FolderGit2, GitBranch, Lock, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { DeployForm, type Repo } from "~/components/abhash/github/github-hub";
import { EmptyState } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { DropdownMenuItem } from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "~/components/ui/sheet";
import { Skeleton } from "~/components/ui/skeleton";
import { api } from "~/utils/api";

export function AddFromRepository({
	projectId,
	environmentId,
}: {
	projectId: string;
	environmentId: string;
}) {
	const [open, setOpen] = useState(false);
	const [repo, setRepo] = useState<Repo | null>(null);
	const close = () => {
		setOpen(false);
		setRepo(null);
	};
	return (
		<>
			<DropdownMenuItem
				className="w-full cursor-pointer space-x-3"
				onSelect={(e) => {
					e.preventDefault();
					setOpen(true);
				}}
			>
				<FolderGit2 className="size-4 text-muted-foreground" />
				<span>From repository</span>
			</DropdownMenuItem>
			<Sheet open={open} onOpenChange={(next) => !next && close()}>
				{repo ? (
					<DeployForm
						repo={repo}
						open={open}
						presetProjectId={projectId}
						presetEnvironmentId={environmentId}
						onClose={close}
						onBack={() => setRepo(null)}
					/>
				) : (
					<RepoPicker enabled={open} onPick={setRepo} />
				)}
			</Sheet>
		</>
	);
}

function RepoPicker({
	enabled,
	onPick,
}: {
	enabled: boolean;
	onPick: (repo: Repo) => void;
}) {
	const { data, isLoading } = api.githubHub.overview.useQuery(undefined, {
		enabled,
		staleTime: 60_000,
	});
	const [query, setQuery] = useState("");
	const repos = useMemo(() => {
		const q = query.trim().toLowerCase();
		return (data?.accounts ?? [])
			.flatMap((a) => a.repos)
			.filter((r) => !r.archived)
			.filter((r) => !q || r.fullName.toLowerCase().includes(q))
			.sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""));
	}, [data, query]);

	return (
		<SheetContent className="flex w-full flex-col gap-0 sm:max-w-md">
			<SheetHeader>
				<SheetTitle>Add from a repository</SheetTitle>
				<SheetDescription>
					Pick a repository. Dokploy reads it and lists what it can run.
				</SheetDescription>
			</SheetHeader>
			<div className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-2">
				<div className="relative">
					<Search className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-3 z-10 size-4 text-muted-foreground" />
					<Input
						autoFocus
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Search repositories"
						className="pl-9"
						aria-label="Search repositories"
					/>
				</div>
				{isLoading ? (
					<div className="flex flex-col gap-2" aria-busy="true">
						{[0.7, 0.5, 0.6, 0.4].map((w) => (
							<div
								key={w}
								className="flex flex-col gap-2 rounded-xl border p-3"
							>
								<Skeleton className="h-3.5" style={{ width: `${w * 100}%` }} />
								<Skeleton className="h-2.5 w-24" />
							</div>
						))}
					</div>
				) : !data || data.accounts.length === 0 ? (
					<EmptyState
						icon={FolderGit2}
						title="No GitHub connection yet"
						description="Connect GitHub on the Repositories page, then come back."
						action={
							<Button variant="outline" size="sm" asChild>
								<Link to="/dashboard/repositories">Open Repositories</Link>
							</Button>
						}
					/>
				) : repos.length === 0 ? (
					<EmptyState
						icon={Search}
						title={query ? "No repository matches" : "No repositories yet"}
						description={
							query
								? "Try part of the name."
								: "The GitHub App can't see any repository. Give it access on GitHub."
						}
					/>
				) : (
					<ul className="divide-y overflow-hidden rounded-xl border bg-card">
						{repos.map((repo) => (
							<li key={`${repo.githubId}:${repo.fullName}`}>
								<button
									type="button"
									onClick={() => onPick(repo)}
									className="flex w-full flex-col gap-1 px-3 py-2.5 text-left transition-colors duration-100 hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
								>
									<span className="flex min-w-0 items-center gap-2 text-sm">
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
									</span>
									<span className="flex items-center gap-3 text-muted-foreground text-xs">
										{repo.language && <span>{repo.language}</span>}
										<span className="inline-flex items-center gap-1">
											<GitBranch className="size-3" />
											{repo.defaultBranch}
										</span>
									</span>
								</button>
							</li>
						))}
					</ul>
				)}
			</div>
		</SheetContent>
	);
}
