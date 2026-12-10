import { formatDate } from "date-fns";
import {
	ExternalLinkIcon,
	GitBranch,
	ImportIcon,
	Loader2,
	Trash2,
	Users,
} from "lucide-react";
import { toast } from "sonner";
import {
	BitbucketIcon,
	GiteaIcon,
	GithubIcon,
	GitlabIcon,
} from "~/components/icons/data-tools-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Badge } from "~/components/ui/badge";
import { Button, buttonVariants } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { api } from "~/utils/api";
import { DEFAULT_GITHUB_URL } from "~/utils/github-utils";
import { AddBitbucketProvider } from "./bitbucket/add-bitbucket-provider";
import { EditBitbucketProvider } from "./bitbucket/edit-bitbucket-provider";
import { AddGiteaProvider } from "./gitea/add-gitea-provider";
import { EditGiteaProvider } from "./gitea/edit-gitea-provider";
import { AddGithubProvider } from "./github/add-github-provider";
import { EditGithubProvider } from "./github/edit-github-provider";
import { AddGitlabProvider } from "./gitlab/add-gitlab-provider";
import { EditGitlabProvider } from "./gitlab/edit-gitlab-provider";

export const ShowGitProviders = () => {
	const { data, isPending, refetch } = api.gitProvider.getAll.useQuery();
	const { mutateAsync, isPending: isRemoving } =
		api.gitProvider.remove.useMutation();
	const { mutateAsync: toggleShare, isPending: isToggling } =
		api.gitProvider.toggleShare.useMutation();
	const { data: currentMember } = api.user.get.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const isOrgAdmin =
		currentMember?.role === "owner" || currentMember?.role === "admin";

	const addButtons = permissions?.gitProviders.create ? (
		<div className="flex flex-wrap items-center gap-2">
			<AddGithubProvider />
			<AddGitlabProvider />
			<AddBitbucketProvider />
			<AddGiteaProvider />
		</div>
	) : undefined;

	return (
		<PageContainer>
			<PageHeader
				title="Git providers"
				description="Connect GitHub, GitLab, Bitbucket or Gitea so services can deploy from their repositories."
				actions={addButtons}
			/>
			{isPending ? (
				<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Loading…
				</div>
			) : data?.length === 0 ? (
				<EmptyState
					icon={GitBranch}
					title="No Git providers yet"
					description="Connect a provider above to deploy services straight from a repository."
				/>
			) : (
				<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
					{data?.map((gitProvider) => {
						const isGithub = gitProvider.providerType === "github";
						const isGitlab = gitProvider.providerType === "gitlab";
						const isBitbucket = gitProvider.providerType === "bitbucket";
						const isGitea = gitProvider.providerType === "gitea";
						const canManage = gitProvider.isOwner || isOrgAdmin;

						const haveGithubRequirements =
							isGithub && gitProvider.github?.isConfigured;

						const haveGitlabRequirements =
							isGitlab && gitProvider.gitlab?.isConfigured;

						return (
							<div
								key={gitProvider.gitProviderId}
								className="flex min-h-14 items-center justify-between gap-4 py-2"
							>
								<div className="flex min-w-0 items-center gap-3">
									<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
										{isGithub && <GithubIcon className="size-4" />}
										{isGitlab && <GitlabIcon className="size-4" />}
										{isBitbucket && <BitbucketIcon className="size-4" />}
										{isGitea && <GiteaIcon className="size-4" />}
									</div>
									<div className="flex min-w-0 flex-col gap-0.5">
										<span className="flex items-center gap-2 text-sm font-medium">
											<span className="truncate">{gitProvider.name}</span>
											{!gitProvider.isOwner && (
												<Badge variant="secondary" className="text-xs">
													<Users className="mr-1 size-3" />
													Shared
												</Badge>
											)}
										</span>
										<span className="truncate text-[13px] text-muted-foreground">
											<span className="capitalize">
												{gitProvider.providerType}
											</span>
											{isGithub &&
												gitProvider.github?.githubUrl &&
												gitProvider.github.githubUrl !== DEFAULT_GITHUB_URL &&
												` · ${gitProvider.github.githubUrl}`}
											{" · "}
											{formatDate(gitProvider.createdAt, "yyyy-MM-dd HH:mm")}
										</span>
									</div>
								</div>

								<div className="flex shrink-0 items-center gap-1">
									{gitProvider.isOwner && (
										<TooltipProvider delayDuration={0}>
											<Tooltip>
												<TooltipTrigger asChild>
													<div className="mr-2 flex items-center gap-1.5">
														<Users className="size-4 text-muted-foreground" />
														<Switch
															aria-label="Share with the organization"
															disabled={isToggling}
															checked={gitProvider.sharedWithOrganization}
															onCheckedChange={async (checked) => {
																await toggleShare({
																	gitProviderId: gitProvider.gitProviderId,
																	sharedWithOrganization: checked,
																})
																	.then(() => {
																		toast.success(
																			checked
																				? "Provider shared with organization"
																				: "Provider unshared",
																		);
																		refetch();
																	})
																	.catch(() => {
																		toast.error("Error updating sharing");
																	});
															}}
														/>
													</div>
												</TooltipTrigger>
												<TooltipContent>
													Share with entire organization
												</TooltipContent>
											</Tooltip>
										</TooltipProvider>
									)}

									{isBitbucket && gitProvider.bitbucket?.isDeprecated ? (
										<Badge variant="yellow">Deprecated</Badge>
									) : null}

									{!haveGithubRequirements && isGithub && (
										<div className="flex flex-row gap-1 items-center">
											<Badge variant="outline" className="text-xs">
												Action required
											</Badge>
											<a
												href={`${gitProvider?.github?.githubAppName}/installations/new?state=gh_setup:${gitProvider?.github?.githubId}`}
												aria-label="Finish setup"
												className={buttonVariants({
													size: "icon",
													variant: "ghost",
												})}
											>
												<ImportIcon className="size-4" />
											</a>
										</div>
									)}
									{haveGithubRequirements && isGithub && (
										<div className="flex flex-col gap-1">
											<a
												href={`${gitProvider?.github?.githubAppName}`}
												target="_blank"
												rel="noopener"
												aria-label="Open GitHub app"
												className={buttonVariants({
													size: "icon",
													variant: "ghost",
												})}
											>
												<ExternalLinkIcon className="size-4" />
											</a>
										</div>
									)}
									{!haveGitlabRequirements && isGitlab && (
										<div className="flex flex-row gap-1 items-center">
											<Badge variant="outline" className="text-xs">
												Action required
											</Badge>
											<a
												href={`/api/providers/gitlab/authorize?gitlabId=${gitProvider.gitlab?.gitlabId}`}
												target="_blank"
												rel="noopener"
												aria-label="Finish setup"
												className={buttonVariants({
													size: "icon",
													variant: "ghost",
												})}
											>
												<ImportIcon className="size-4" />
											</a>
										</div>
									)}

									{canManage && (
										<>
											{isGithub &&
												haveGithubRequirements &&
												gitProvider.github?.githubId && (
													<EditGithubProvider
														githubId={gitProvider.github.githubId}
													/>
												)}

											{isGitlab && gitProvider.gitlab?.gitlabId && (
												<EditGitlabProvider
													gitlabId={gitProvider.gitlab.gitlabId}
												/>
											)}

											{isBitbucket && gitProvider.bitbucket?.bitbucketId && (
												<EditBitbucketProvider
													bitbucketId={gitProvider.bitbucket.bitbucketId}
												/>
											)}

											{isGitea && gitProvider.gitea?.giteaId && (
												<EditGiteaProvider
													giteaId={gitProvider.gitea.giteaId}
												/>
											)}

											<DialogAction
												title="Delete Git provider"
												description={
													gitProvider.sharedWithOrganization
														? "This provider is shared with the organization. Deleting it will remove access for all members. Are you sure?"
														: "Are you sure you want to delete this Git provider?"
												}
												type="destructive"
												onClick={async () => {
													await mutateAsync({
														gitProviderId: gitProvider.gitProviderId,
													})
														.then(() => {
															toast.success("Git provider deleted");
															refetch();
														})
														.catch(() => {
															toast.error("Error deleting Git provider");
														});
												}}
											>
												<Button
													aria-label="Delete"
													variant="ghost"
													size="icon"
													className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
													isLoading={isRemoving}
												>
													<Trash2 className="size-4" />
												</Button>
											</DialogAction>
										</>
									)}
								</div>
							</div>
						);
					})}
				</div>
			)}
		</PageContainer>
	);
};
