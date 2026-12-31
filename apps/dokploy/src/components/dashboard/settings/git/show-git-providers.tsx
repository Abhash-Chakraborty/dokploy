import { formatDate } from "date-fns";
import {
	ExternalLinkIcon,
	GitBranch,
	ImportIcon,
	Trash2,
	Users,
} from "lucide-react";
import { toast } from "sonner";
import {
	AzureDevopsIcon,
	BitbucketIcon,
	GiteaIcon,
	GithubIcon,
	GitlabIcon,
} from "~/components/icons/data-tools-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState } from "~/components/shared/layout";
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
import { RecordGridSkeleton, RecordTile } from "../record-tile";
import {
	AddAzureDevopsProvider,
	EditAzureDevopsProvider,
} from "./azure-devops/handle-azure-devops-provider";
import { AddBitbucketProvider } from "./bitbucket/add-bitbucket-provider";
import { EditBitbucketProvider } from "./bitbucket/edit-bitbucket-provider";
import { AddGiteaProvider } from "./gitea/add-gitea-provider";
import { EditGiteaProvider } from "./gitea/edit-gitea-provider";
import { AddGithubProvider } from "./github/add-github-provider";
import { EditGithubProvider } from "./github/edit-github-provider";
import { AddGitlabProvider } from "./gitlab/add-gitlab-provider";
import { EditGitlabProvider } from "./gitlab/edit-gitlab-provider";
import { ManageRepositoryExclusions } from "./manage-repository-exclusions";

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
	const { data: accountTypes } = api.githubHub.accountTypes.useQuery(
		undefined,
		{
			enabled: !!data?.some(
				(p) =>
					p.providerType === "github" && p.isOwner && !p.sharedWithOrganization,
			),
			staleTime: 10 * 60_000,
		},
	);
	const share = async (gitProviderId: string, checked: boolean) => {
		await toggleShare({ gitProviderId, sharedWithOrganization: checked })
			.then(() => {
				toast.success(
					checked ? "Provider shared with organization" : "Provider unshared",
				);
				refetch();
			})
			.catch(() => {
				toast.error("Error updating sharing");
			});
	};

	const addButtons = permissions?.gitProviders.create ? (
		<div className="flex flex-wrap items-center gap-2">
			<AddGithubProvider />
			<AddGitlabProvider />
			<AddBitbucketProvider />
			<AddGiteaProvider />
			<AddAzureDevopsProvider />
		</div>
	) : undefined;

	return (
		<PageContainer>
			<PageHeader
				title="Git providers"
				description="Connect GitHub, GitLab, Bitbucket, Gitea or Azure DevOps so services can deploy from their repositories."
				actions={addButtons}
			/>
			{isPending ? (
				<RecordGridSkeleton tileHeight={118} />
			) : data?.length === 0 ? (
				<EmptyState
					icon={GitBranch}
					title="No Git providers yet"
					description="Connect a provider above to deploy services straight from a repository."
				/>
			) : (
				<Bento>
					{data?.map((gitProvider) => {
						const isGithub = gitProvider.providerType === "github";
						const isGitlab = gitProvider.providerType === "gitlab";
						const isBitbucket = gitProvider.providerType === "bitbucket";
						const isGitea = gitProvider.providerType === "gitea";
						const isAzureDevops = gitProvider.providerType === "azure-devops";
						const canManage = gitProvider.isOwner || isOrgAdmin;

						const haveGithubRequirements =
							isGithub && gitProvider.github?.isConfigured;

						const haveGitlabRequirements =
							isGitlab && gitProvider.gitlab?.isConfigured;

						const needsSetup =
							(isGithub && !haveGithubRequirements) ||
							(isGitlab && !haveGitlabRequirements);
						const isDeprecated =
							isBitbucket && gitProvider.bitbucket?.isDeprecated;

						return (
							<RecordTile
								key={gitProvider.gitProviderId}
								media={
									<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
										{isGithub && <GithubIcon className="size-4" />}
										{isGitlab && <GitlabIcon className="size-4" />}
										{isBitbucket && <BitbucketIcon className="size-4" />}
										{isGitea && <GiteaIcon className="size-4" />}
										{isAzureDevops && <AzureDevopsIcon className="size-4" />}
									</div>
								}
								title={gitProvider.name}
								meta={
									<>
										<span className={isAzureDevops ? undefined : "capitalize"}>
											{isAzureDevops
												? "Azure DevOps"
												: gitProvider.providerType}
										</span>
										{isGithub &&
											gitProvider.github?.githubUrl &&
											gitProvider.github.githubUrl !== DEFAULT_GITHUB_URL &&
											` · ${gitProvider.github.githubUrl}`}
										{" · "}
										{formatDate(gitProvider.createdAt, "yyyy-MM-dd HH:mm")}
									</>
								}
								actions={
									<>
										{haveGithubRequirements && isGithub && (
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

												{isAzureDevops &&
													gitProvider.azureDevops?.azureDevopsId && (
														<EditAzureDevopsProvider
															azureDevopsId={
																gitProvider.azureDevops.azureDevopsId
															}
														/>
													)}

												{!needsSetup && (
													<ManageRepositoryExclusions
														gitProviderId={gitProvider.gitProviderId}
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
									</>
								}
							>
								<div className="mt-auto flex min-h-8 flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
									<div className="flex min-w-0 items-center gap-1.5">
										{needsSetup ? (
											<>
												<Badge variant="outline" className="text-xs">
													Action required
												</Badge>
												{isGithub && (
													<a
														href={`${gitProvider?.github?.githubAppName}/installations/new?state=gh_setup:${gitProvider?.github?.githubId}`}
														aria-label="Finish setup"
														className={buttonVariants({
															size: "icon-sm",
															variant: "ghost",
														})}
													>
														<ImportIcon className="size-4" />
													</a>
												)}
												{isGitlab && (
													<a
														href={`/api/providers/gitlab/authorize?gitlabId=${gitProvider.gitlab?.gitlabId}`}
														target="_blank"
														rel="noopener"
														aria-label="Finish setup"
														className={buttonVariants({
															size: "icon-sm",
															variant: "ghost",
														})}
													>
														<ImportIcon className="size-4" />
													</a>
												)}
											</>
										) : isDeprecated ? (
											<Badge variant="yellow">Deprecated</Badge>
										) : !gitProvider.isOwner ? (
											<Badge variant="secondary" className="text-xs">
												<Users className="mr-1 size-3" />
												Shared with you
											</Badge>
										) : isGithub &&
											!gitProvider.sharedWithOrganization &&
											gitProvider.github?.githubId &&
											accountTypes?.[gitProvider.github.githubId] ===
												"Organization" ? (
											<span className="truncate text-[13px] text-muted-foreground">
												Only you can use this connection ·{" "}
												<button
													type="button"
													disabled={isToggling}
													className="text-foreground underline-offset-4 hover:underline disabled:opacity-50"
													onClick={() => share(gitProvider.gitProviderId, true)}
												>
													Share with organization
												</button>
											</span>
										) : (
											<span className="truncate text-[13px] text-muted-foreground">
												{gitProvider.sharedWithOrganization
													? "Shared with the organization"
													: "Only you can use it"}
											</span>
										)}
									</div>
									{gitProvider.isOwner && (
										<TooltipProvider delayDuration={0}>
											<Tooltip>
												<TooltipTrigger asChild>
													<span className="flex items-center">
														<Switch
															aria-label="Share with the organization"
															disabled={isToggling}
															checked={gitProvider.sharedWithOrganization}
															onCheckedChange={(checked) =>
																share(gitProvider.gitProviderId, checked)
															}
														/>
													</span>
												</TooltipTrigger>
												<TooltipContent>
													Share with entire organization
												</TooltipContent>
											</Tooltip>
										</TooltipProvider>
									)}
								</div>
							</RecordTile>
						);
					})}
				</Bento>
			)}
		</PageContainer>
	);
};
