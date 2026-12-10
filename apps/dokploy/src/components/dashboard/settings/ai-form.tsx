"use client";

import { BotIcon, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { HandleAi } from "./handle-ai";
import { HandleAiProviders } from "./handle-ai-providers";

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
					<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
						Loading…
					</div>
				) : aiConfigs?.length === 0 ? (
					<EmptyState
						icon={BotIcon}
						title="No AI models yet"
						description="Add a provider and model to turn on the AI features."
						action={permissions?.ai.create ? <HandleAi /> : undefined}
					/>
				) : (
					<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
						{aiConfigs?.map((config) => (
							<div
								key={config.aiId}
								className="flex min-h-14 items-center justify-between gap-4 py-2"
							>
								<div className="flex min-w-0 flex-col gap-0.5">
									<span className="truncate text-sm font-medium">
										{config.name}
									</span>
									<span className="truncate font-mono text-[13px] text-muted-foreground">
										{config.model}
									</span>
								</div>
								<div className="flex shrink-0 items-center gap-1">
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
								</div>
							</div>
						))}
					</div>
				)}
			</div>
		</PageContainer>
	);
};
