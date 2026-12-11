"use client";

import { BotIcon, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { HandleAi } from "./handle-ai";
import { HandleAiProviders } from "./handle-ai-providers";
import { RecordGridSkeleton, RecordTile } from "./record-tile";

export const AiForm = () => {
	const { data: aiConfigs, refetch, isPending } = api.ai.getAll.useQuery();
	const { mutateAsync, isPending: isRemoving } = api.ai.delete.useMutation();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const { data: currentUser } = api.user.get.useQuery();

	const isOrgAdmin =
		currentUser?.role === "owner" || currentUser?.role === "admin";

	return (
		<PageContainer>
			<PageHeader
				title="AI"
				description="The models and API keys Dokploy's AI features use."
				actions={
					<div className="flex flex-wrap items-center gap-2">
						{isOrgAdmin && <HandleAiProviders />}
						{permissions?.ai.create && aiConfigs && aiConfigs?.length > 0 && (
							<HandleAi />
						)}
					</div>
				}
			/>
			<div>
				{isPending ? (
					<RecordGridSkeleton />
				) : aiConfigs?.length === 0 ? (
					<EmptyState
						icon={BotIcon}
						title="No AI models yet"
						description="Add a provider and model to turn on the AI features."
						action={permissions?.ai.create ? <HandleAi /> : undefined}
					/>
				) : (
					<Bento>
						{aiConfigs?.map((config) => (
							<RecordTile
								key={config.aiId}
								icon={BotIcon}
								title={config.name}
								meta={<span className="font-mono">{config.model}</span>}
								actions={
									<>
										{permissions?.ai.update && <HandleAi aiId={config.aiId} />}
										{permissions?.ai.delete && (
											<DialogAction
												title="Delete AI model"
												description="Are you sure you want to delete this AI model?"
												type="destructive"
												onClick={async () => {
													await mutateAsync({
														aiId: config.aiId,
													})
														.then(() => {
															toast.success("AI model deleted");
															refetch();
														})
														.catch(() => {
															toast.error("Error deleting AI");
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
										)}
									</>
								}
							/>
						))}
					</Bento>
				)}
			</div>
		</PageContainer>
	);
};
