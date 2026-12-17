import { Link } from "@tanstack/react-router";
import { formatDistanceToNow } from "date-fns";
import { Clock, ExternalLinkIcon, KeyIcon, Tag, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ConnectAgent } from "~/components/abhash/agents/connect-agent";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState, Tile, type TileSpan } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { AddApiKey } from "./add-api-key";

export const ShowApiKeys = ({ span = 6 }: { span?: TileSpan }) => {
	const { data, refetch } = api.user.get.useQuery();
	const { mutateAsync: deleteApiKey, isPending: isLoadingDelete } =
		api.user.deleteApiKey.useMutation();

	return (
		<Tile
			span={span}
			title="Your keys"
			description="For AI tools, scripts and the Dokploy CLI. Each key acts as you, with exactly your access."
			actions={
				<>
					<Button variant="ghost" asChild>
						<Link to="/swagger" target="_blank">
							API reference
							<ExternalLinkIcon className="size-3.5" />
						</Link>
					</Button>
					<AddApiKey />
				</>
			}
		>
			{data?.user.apiKeys && data.user.apiKeys.length > 0 ? (
				<div className="flex flex-col divide-y divide-border/70">
					{data.user.apiKeys.map((apiKey) => (
						<div
							key={apiKey.id}
							className="flex min-h-14 items-center justify-between gap-4 py-2"
						>
							<div className="flex min-w-0 flex-col gap-0.5">
								<span className="truncate text-sm font-medium">
									{apiKey.name}
								</span>
								<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
									<span className="flex items-center gap-1">
										<Clock className="size-3.5" />
										Created {formatDistanceToNow(new Date(apiKey.createdAt))}{" "}
										ago
									</span>
									{apiKey.prefix && (
										<span className="flex items-center gap-1 font-mono">
											<Tag className="size-3.5" />
											{apiKey.prefix}
										</span>
									)}
									{apiKey.expiresAt && (
										<span>
											Expires in{" "}
											{formatDistanceToNow(new Date(apiKey.expiresAt))}
										</span>
									)}
								</div>
							</div>
							<DialogAction
								title="Delete API key"
								description="Are you sure you want to delete this API key? This action cannot be undone."
								type="destructive"
								onClick={async () => {
									try {
										await deleteApiKey({
											apiKeyId: apiKey.id,
										});
										await refetch();
										toast.success("API key deleted");
									} catch (error) {
										toast.error(
											error instanceof Error
												? error.message
												: "Error deleting API key",
										);
									}
								}}
							>
								<Button
									aria-label="Delete"
									variant="ghost"
									size="icon"
									className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
									isLoading={isLoadingDelete}
								>
									<Trash2 className="size-4" />
								</Button>
							</DialogAction>
						</div>
					))}
				</div>
			) : (
				<EmptyState
					icon={KeyIcon}
					title="No API keys yet"
					description="Generate a key to script deploys or use the Dokploy CLI."
				/>
			)}
			<ConnectAgent />
		</Tile>
	);
};
