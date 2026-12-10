import {
	Folder,
	FolderOpen,
	Loader2,
	MousePointerClick,
	Workflow,
} from "lucide-react";
import React from "react";
import { AlertBlock } from "~/components/shared/alert-block";
import { CapabilityNotice } from "~/components/shared/capability-notice";
import { InfoTooltip } from "~/components/shared/info-tooltip";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Tree } from "~/components/ui/file-tree";
import { api } from "~/utils/api";
import { ShowTraefikFile } from "./show-traefik-file";

interface Props {
	serverId?: string;
	headerActions?: React.ReactNode;
}
export const ShowTraefikSystem = ({ serverId, headerActions }: Props) => {
	const [file, setFile] = React.useState<null | string>(null);

	const {
		data: directories,
		isLoading,
		error,
		isError,
	} = api.settings.readDirectories.useQuery(
		{
			serverId,
		},
		{
			retry: 2,
		},
	);

	const { data: capabilities } = api.settings.getHostCapabilities.useQuery({
		serverId,
	});
	const traefikConfig = capabilities?.traefikConfig;

	return (
		<PageContainer>
			<PageHeader
				title={
					<span className="flex items-center gap-2">
						Traefik file system
						<InfoTooltip
							variant="warning"
							content="Adding invalid configuration to existing files can break your Traefik instance, preventing access to your applications. Only advanced users should edit these files."
						/>
					</span>
				}
				description="Files and directories in /etc/dokploy/traefik."
				actions={headerActions}
			/>
			<div>
				<div className="flex w-full flex-col gap-4 lg:flex-row lg:gap-6">
					{isError && (
						<AlertBlock type="error" className="w-full">
							{error?.message}
						</AlertBlock>
					)}
					{isLoading && (
						<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
							<Loader2 className="size-4 animate-spin" />
							Loading files
						</div>
					)}
					{directories?.length === 0 &&
						(traefikConfig && !traefikConfig.available ? (
							<CapabilityNotice
								title="Traefik isn't managed here"
								detail={traefikConfig.detail}
								icon={FolderOpen}
								action={{
									label: "Open server settings",
									href: "/dashboard/settings/server",
								}}
							/>
						) : (
							<EmptyState
								icon={FolderOpen}
								title="No configuration files found"
								description={
									<>
										There are no directories or files in{" "}
										<code className="rounded bg-muted px-1.5 py-0.5 text-xs">
											/etc/dokploy/traefik
										</code>{" "}
										on this server yet.
									</>
								}
								className="w-full"
							/>
						))}
					{directories && directories?.length > 0 && (
						<>
							<Tree
								data={directories}
								className="w-full rounded-lg border border-border lg:h-[660px] lg:max-w-[19rem]"
								onSelectChange={(item) => setFile(item?.id || null)}
								folderIcon={Folder}
								itemIcon={Workflow}
							/>
							<div className="min-w-0 w-full">
								{file ? (
									<ShowTraefikFile path={file} serverId={serverId} />
								) : (
									<EmptyState
										icon={MousePointerClick}
										title="Select a file to edit"
										description="Choose a file from the tree to view and edit its contents."
									/>
								)}
							</div>
						</>
					)}
				</div>
			</div>
		</PageContainer>
	);
};
