import { AlertCircle, GitBranch, Unlink } from "lucide-react";
import {
	BitbucketIcon,
	GiteaIcon,
	GithubIcon,
	GitIcon,
	GitlabIcon,
} from "~/components/icons/data-tools-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import { KeyValue, KeyValueList } from "~/components/shared/layout";
import { Alert, AlertDescription } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import type { RouterOutputs } from "~/utils/api";

interface Props {
	service:
		| RouterOutputs["application"]["one"]
		| RouterOutputs["compose"]["one"];
	onDisconnect: () => void;
}

export const UnauthorizedGitProvider = ({ service, onDisconnect }: Props) => {
	const getProviderIcon = (sourceType: string) => {
		switch (sourceType) {
			case "github":
				return <GithubIcon className="size-5 text-muted-foreground" />;
			case "gitlab":
				return <GitlabIcon className="size-5 text-muted-foreground" />;
			case "bitbucket":
				return <BitbucketIcon className="size-5 text-muted-foreground" />;
			case "gitea":
				return <GiteaIcon className="size-5 text-muted-foreground" />;
			case "git":
				return <GitIcon className="size-5 text-muted-foreground" />;
			default:
				return <GitBranch className="size-5 text-muted-foreground" />;
		}
	};

	const getRepositoryInfo = () => {
		switch (service.sourceType) {
			case "github":
				return {
					repo: service.repository,
					branch: service.branch,
					owner: service.owner,
				};
			case "gitlab":
				return {
					repo: service.gitlabRepository,
					branch: service.gitlabBranch,
					owner: service.gitlabOwner,
				};
			case "bitbucket":
				return {
					repo: service.bitbucketRepository,
					branch: service.bitbucketBranch,
					owner: service.bitbucketOwner,
				};
			case "gitea":
				return {
					repo: service.giteaRepository,
					branch: service.giteaBranch,
					owner: service.giteaOwner,
				};
			case "git":
				return {
					repo: service.customGitUrl,
					branch: service.customGitBranch,
					owner: null,
				};
			default:
				return { repo: null, branch: null, owner: null };
		}
	};

	const { repo, branch, owner } = getRepositoryInfo();

	return (
		<div className="flex max-w-3xl flex-col gap-4">
			<Alert>
				<AlertCircle className="h-4 w-4" />
				<AlertDescription>
					This service is connected to a {service.sourceType} repository through
					a Git provider you don't have access to. You can see the repository
					below but can't change it.
				</AlertDescription>
			</Alert>

			<div className="flex items-center gap-2 text-sm font-medium">
				{getProviderIcon(service.sourceType)}
				<span className="capitalize">{service.sourceType} repository</span>
			</div>
			<KeyValueList>
				{owner && <KeyValue label="Owner">{owner}</KeyValue>}
				{repo && (
					<KeyValue label="Repository">
						<span className="truncate">{repo}</span>
					</KeyValue>
				)}
				{branch && <KeyValue label="Branch">{branch}</KeyValue>}
			</KeyValueList>

			<div className="flex flex-col gap-2">
				<DialogAction
					title="Disconnect repository"
					description="Are you sure you want to disconnect this repository?"
					type="default"
					onClick={async () => {
						onDisconnect();
					}}
				>
					<Button variant="secondary" className="w-fit">
						<Unlink className="size-4" />
						Disconnect repository
					</Button>
				</DialogAction>
				<p className="text-[13px] text-muted-foreground">
					After disconnecting you can connect a repository through your own Git
					providers.
				</p>
			</div>
		</div>
	);
};
