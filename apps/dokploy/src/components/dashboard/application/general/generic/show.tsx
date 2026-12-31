import { Link } from "@tanstack/react-router";
import { Plug, UploadCloud } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SaveDockerProvider } from "~/components/dashboard/application/general/generic/save-docker-provider";
import { SaveGitProvider } from "~/components/dashboard/application/general/generic/save-git-provider";
import { SaveGiteaProvider } from "~/components/dashboard/application/general/generic/save-gitea-provider";
import { SaveGithubProvider } from "~/components/dashboard/application/general/generic/save-github-provider";
import { ProviderSkeleton } from "~/components/dashboard/shared/service-skeletons";
import {
	AzureDevopsIcon,
	BitbucketIcon,
	DockerIcon,
	GiteaIcon,
	GithubIcon,
	GitIcon,
	GitlabIcon,
} from "~/components/icons/data-tools-icons";
import { EmptyState } from "~/components/shared/layout";
import { ReadOnlyFieldset, ReadOnlyNote } from "~/components/shared/read-only";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { usePermissions } from "~/hooks/use-permissions";
import { api } from "~/utils/api";
import { SaveAzureDevopsProvider } from "./save-azure-devops-provider";
import { SaveBitbucketProvider } from "./save-bitbucket-provider";
import { SaveDragNDrop } from "./save-drag-n-drop";
import { SaveGitlabProvider } from "./save-gitlab-provider";
import { UnauthorizedGitProvider } from "./unauthorized-git-provider";

type TabState =
	| "github"
	| "docker"
	| "git"
	| "drop"
	| "gitlab"
	| "bitbucket"
	| "gitea"
	| "azure-devops";

interface Props {
	applicationId: string;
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

export const ShowProviderForm = ({ applicationId }: Props) => {
	const { data: permissions } = usePermissions();
	const readOnly = !permissions?.service.create;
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

	const { data: application, refetch } = api.application.one.useQuery({
		applicationId,
	});
	const { mutateAsync: disconnectGitProvider } =
		api.application.disconnectGitProvider.useMutation();

	const [tab, setSab] = useState<TabState>(application?.sourceType || "github");

	// A Docker image has no build step, so the build tile beside this one is gone.
	const span = application?.sourceType === "docker" ? 12 : 7;

	const isLoading =
		isLoadingGithub ||
		isLoadingGitlab ||
		isLoadingBitbucket ||
		isLoadingGitea ||
		isLoadingAzureDevops;

	const handleDisconnect = async () => {
		try {
			await disconnectGitProvider({ applicationId });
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
			<Card span={span}>
				<CardHeader>
					<CardTitle>Provider</CardTitle>
					<CardDescription>
						Where this service gets its source code.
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
		application &&
		!application.hasGitProviderAccess &&
		application.sourceType !== "docker" &&
		application.sourceType !== "drop"
	) {
		return (
			<Card span={span}>
				<CardHeader>
					<CardTitle>Provider</CardTitle>
					<CardDescription>
						This repository was connected through a provider you can't access.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<ReadOnlyFieldset readOnly={readOnly}>
						<UnauthorizedGitProvider
							service={application}
							onDisconnect={handleDisconnect}
						/>
					</ReadOnlyFieldset>
				</CardContent>
			</Card>
		);
	}

	return (
		<Card span={span}>
			<CardHeader>
				<CardTitle>Provider</CardTitle>
				<CardDescription>
					Where this service gets its source code.
				</CardDescription>
				{readOnly && <ReadOnlyNote />}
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
								<GiteaIcon className="size-4 text-current fill-current" />
								Gitea
							</TabsTrigger>
							<TabsTrigger value="azure-devops" className="gap-2">
								<AzureDevopsIcon className="size-4" />
								Azure DevOps
							</TabsTrigger>
							<TabsTrigger value="docker" className="gap-2">
								<DockerIcon className="size-5 text-current" />
								Docker
							</TabsTrigger>
							<TabsTrigger value="git" className="gap-2">
								<GitIcon />
								Git
							</TabsTrigger>
							<TabsTrigger value="drop" className="gap-2">
								<UploadCloud className="size-5 text-current" />
								Drop
							</TabsTrigger>
						</TabsList>
					</div>

					<ReadOnlyFieldset readOnly={readOnly}>
						<TabsContent value="github" className="w-full pt-4">
							{githubProviders && githubProviders?.length > 0 ? (
								<SaveGithubProvider applicationId={applicationId} />
							) : (
								<NoProviderAccount provider="GitHub" />
							)}
						</TabsContent>
						<TabsContent value="gitlab" className="w-full pt-4">
							{gitlabProviders && gitlabProviders?.length > 0 ? (
								<SaveGitlabProvider applicationId={applicationId} />
							) : (
								<NoProviderAccount provider="GitLab" />
							)}
						</TabsContent>
						<TabsContent value="bitbucket" className="w-full pt-4">
							{bitbucketProviders && bitbucketProviders?.length > 0 ? (
								<SaveBitbucketProvider applicationId={applicationId} />
							) : (
								<NoProviderAccount provider="Bitbucket" />
							)}
						</TabsContent>
						<TabsContent value="gitea" className="w-full pt-4">
							{giteaProviders && giteaProviders?.length > 0 ? (
								<SaveGiteaProvider applicationId={applicationId} />
							) : (
								<NoProviderAccount provider="Gitea" />
							)}
						</TabsContent>
						<TabsContent value="azure-devops" className="w-full pt-4">
							{azureDevopsProviders && azureDevopsProviders.length > 0 ? (
								<SaveAzureDevopsProvider
									id={applicationId}
									type="application"
								/>
							) : (
								<NoProviderAccount provider="Azure DevOps" />
							)}
						</TabsContent>
						<TabsContent value="docker" className="w-full pt-4">
							<SaveDockerProvider applicationId={applicationId} />
						</TabsContent>

						<TabsContent value="git" className="w-full pt-4">
							<SaveGitProvider applicationId={applicationId} />
						</TabsContent>
						<TabsContent value="drop" className="w-full pt-4">
							<SaveDragNDrop applicationId={applicationId} />
						</TabsContent>
					</ReadOnlyFieldset>
				</Tabs>
			</CardContent>
		</Card>
	);
};
