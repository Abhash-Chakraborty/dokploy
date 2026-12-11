import { Folder, FolderOpen, MousePointerClick, Workflow } from "lucide-react";
import React from "react";
import { AlertBlock } from "~/components/shared/alert-block";
import { CapabilityNotice } from "~/components/shared/capability-notice";
import { InfoTooltip } from "~/components/shared/info-tooltip";
import { Bento, EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Tree } from "~/components/ui/file-tree";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { ShowTraefikFile } from "./show-traefik-file";

// Between the two breakpoints the tree keeps a third so the editor stays beside it.
const TREE_SPAN = "@3xl/bento:col-span-2 @5xl/bento:col-span-4";
const EDITOR_SPAN = "@3xl/bento:col-span-4 @5xl/bento:col-span-8";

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
			{isError && (
				<AlertBlock type="error" className="w-full">
					{error?.message}
				</AlertBlock>
			)}
			{isLoading && (
				<Bento>
					<div
						className={cn(
							TREE_SPAN,
							"min-w-0 rounded-xl border border-border px-3 lg:h-[660px]",
						)}
					>
						<ListSkeleton rowHeight={36} columns={1} />
					</div>
					<div
						aria-hidden
						className={cn(EDITOR_SPAN, "flex min-w-0 flex-col gap-2")}
					>
						<Skeleton className="h-4 w-28" />
						<Skeleton className="h-3.5 w-64 opacity-70" />
						<Skeleton className="mt-1 h-140 w-full rounded-lg" />
					</div>
				</Bento>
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
				<Bento>
					<div className={cn(TREE_SPAN, "min-w-0")}>
						<Tree
							data={directories}
							className="w-full rounded-xl border border-border lg:h-[660px]"
							onSelectChange={(item) => setFile(item?.id || null)}
							folderIcon={Folder}
							itemIcon={Workflow}
						/>
					</div>
					<div className={cn(EDITOR_SPAN, "min-w-0")}>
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
				</Bento>
			)}
		</PageContainer>
	);
};
