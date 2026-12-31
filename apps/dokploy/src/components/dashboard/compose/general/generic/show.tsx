import { Link } from "@tanstack/react-router";
import { CodeIcon, Plug } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SaveAzureDevopsProvider } from "~/components/dashboard/application/general/generic/save-azure-devops-provider";
import { UnauthorizedGitProvider } from "~/components/dashboard/application/general/generic/unauthorized-git-provider";
import { ProviderSkeleton } from "~/components/dashboard/shared/service-skeletons";
import {
	AzureDevopsIcon,
	BitbucketIcon,
	GiteaIcon,
	GithubIcon,
	GitIcon,
	GitlabIcon,
} from "~/components/icons/data-tools-icons";
import { EmptyState } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { api } from "~/utils/api";
import { ComposeFileEditor } from "../compose-file-editor";
import { ShowConvertedCompose } from "../show-converted-compose";
import { SaveBitbucketProviderCompose } from "./save-bitbucket-provider-compose";
import { SaveGitProviderCompose } from "./save-git-provider-compose";
import { SaveGiteaProviderCompose } from "./save-gitea-provider-compose";
import { SaveGithubProviderCompose } from "./save-github-provider-compose";
import { SaveGitlabProviderCompose } from "./save-gitlab-provider-compose";

type TabState =
	"github" | "git" | "raw" | "gitlab" | "bitbucket" | "gitea" | "azure-devops";

interface Props {
	composeId: string;
}

const NoProviderAccount = ({ provider }: { provider: string }) => (
	<EmptyState
		icon={Plug}
		title={`No ${provider} account connected`}
		description={`Connect a ${provider} account to deploy from its repositories.`}
		action={
			<Button asChild size="sm" variant="outline">
				<Link to="/dashboard/settings/git-providers">Open Git providers</Link>
			</Button>
		}
	/>
);

export const ShowProviderFormCompose = ({ composeId }: Props) => {
	const { data: githubProviders, isPending: isLoadingGithub } =
		api.github.githubProviders.useQuery();
	const { data: gitlabProviders, isPending: isLoadingGitlab } =
		api.gitlab.gitlabProviders.useQuery();
	const { data: bitbucketProviders, isPending: isLoadingBitbucket } =
		api.bitbucket.bitbucketProviders.useQuery();
	const { data: giteaProviders, isPending: isLoadingGitea } =
		api.gitea.giteaProviders.useQuery();
	const { data: azureDevopsProviders, isPending: isLoadingAzureDevops } =
		api.azureDevops.azureDevopsProviders.useQuery();

	const { mutateAsync: disconnectGitProvider } =
		api.compose.disconnectGitProvider.useMutation();

	const { data: compose, refetch } = api.compose.one.useQuery({ composeId });
	const [tab, setSab] = useState<TabState>(compose?.sourceType || "github");

	const isLoading =
		isLoadingGithub ||
		isLoadingGitlab ||
		isLoadingBitbucket ||
		isLoadingGitea ||
		isLoadingAzureDevops;

	const handleDisconnect = async () => {
		try {
			await disconnectGitProvider({ composeId });
			toast.success("Repository disconnected successfully");
			await refetch();
		} catch (error) {
			toast.error(
				`Failed to disconnect repository: ${
					error instanceof Error ? error.message : "Unknown error"
				}`,
			);
		}
	};

	if (isLoading) {
		return (
			<Card>
				<CardHeader>
					<CardTitle>Provider</CardTitle>
					<CardDescription>
						Where this service gets its compose file.
					</CardDescription>
				</CardHeader>
				<CardContent className="@container">
					<ProviderSkeleton />
				</CardContent>
			</Card>
		);
	}

	// Check if user doesn't have access to the current git provider
	if (
		compose &&
		!compose.hasGitProviderAccess &&
		compose.sourceType !== "raw"
	) {
		return (
			<Card>
				<CardHeader>
					<CardTitle>Provider</CardTitle>
					<CardDescription>
						This repository was connected through a provider you can't access.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<UnauthorizedGitProvider
						service={compose}
						onDisconnect={handleDisconnect}
					/>
				</CardContent>
			</Card>
		);
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>Provider</CardTitle>
				<CardDescription>
					Where this service gets its compose file.
				</CardDescription>
				<CardAction>
					<ShowConvertedCompose composeId={composeId} />
				</CardAction>
			</CardHeader>
			<CardContent>
				<Tabs
					value={tab}
					className="w-full"
					onValueChange={(e) => {
						setSab(e as TabState);
					}}
				>
					<div className="w-full min-w-0">
						<TabsList variant="line" className="gap-2">
							<TabsTrigger value="github" className="gap-2">
								<GithubIcon className="size-4 text-current fill-current" />
								GitHub
							</TabsTrigger>
							<TabsTrigger value="gitlab" className="gap-2">
								<GitlabIcon className="size-4 text-current fill-current" />
								GitLab
							</TabsTrigger>
							<TabsTrigger value="bitbucket" className="gap-2">
								<BitbucketIcon className="size-4 text-current fill-current" />
								Bitbucket
							</TabsTrigger>
							<TabsTrigger value="gitea" className="gap-2">
								<GiteaIcon className="size-4 text-current fill-current" /> Gitea
							</TabsTrigger>
							<TabsTrigger value="azure-devops" className="gap-2">
								<AzureDevopsIcon className="size-4" />
								Azure DevOps
							</TabsTrigger>
							<TabsTrigger value="git" className="gap-2">
								<GitIcon />
								Git
							</TabsTrigger>
							<TabsTrigger value="raw" className="gap-2">
								<CodeIcon className="size-4" />
								Raw
							</TabsTrigger>
						</TabsList>
					</div>

					<TabsContent value="github" className="w-full pt-4">
						{githubProviders && githubProviders?.length > 0 ? (
							<SaveGithubProviderCompose composeId={composeId} />
						) : (
							<NoProviderAccount provider="GitHub" />
						)}
					</TabsContent>
					<TabsContent value="gitlab" className="w-full pt-4">
						{gitlabProviders && gitlabProviders?.length > 0 ? (
							<SaveGitlabProviderCompose composeId={composeId} />
						) : (
							<NoProviderAccount provider="GitLab" />
						)}
					</TabsContent>
					<TabsContent value="bitbucket" className="w-full pt-4">
						{bitbucketProviders && bitbucketProviders?.length > 0 ? (
							<SaveBitbucketProviderCompose composeId={composeId} />
						) : (
							<NoProviderAccount provider="Bitbucket" />
						)}
					</TabsContent>
					<TabsContent value="gitea" className="w-full pt-4">
						{giteaProviders && giteaProviders?.length > 0 ? (
							<SaveGiteaProviderCompose composeId={composeId} />
						) : (
							<NoProviderAccount provider="Gitea" />
						)}
					</TabsContent>
					<TabsContent value="azure-devops" className="w-full pt-4">
						{azureDevopsProviders && azureDevopsProviders.length > 0 ? (
							<SaveAzureDevopsProvider id={composeId} type="compose" />
						) : (
							<NoProviderAccount provider="Azure DevOps" />
						)}
					</TabsContent>
					<TabsContent value="git" className="w-full pt-4">
						<SaveGitProviderCompose composeId={composeId} />
					</TabsContent>

					<TabsContent value="raw" className="flex w-full flex-col gap-4 pt-4">
						<ComposeFileEditor composeId={composeId} />
					</TabsContent>
				</Tabs>
			</CardContent>
		</Card>
	);
};
