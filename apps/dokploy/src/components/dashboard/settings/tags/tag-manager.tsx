import { Loader2, TagIcon, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TagBadge } from "~/components/shared/tag-badge";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { HandleTag } from "./handle-tag";

export const TagManager = () => {
	const utils = api.useUtils();
	const { data: tags, isPending } = api.tag.all.useQuery();
	const { mutateAsync: deleteTag, isPending: isRemoving } =
		api.tag.remove.useMutation();
	const { data: permissions } = api.user.getPermissions.useQuery();

	return (
		<PageContainer>
			<PageHeader
				title="Tags"
				description="Labels for grouping and filtering projects."
				actions={permissions?.tag.create ? <HandleTag /> : undefined}
			/>

			{isPending ? (
				<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Loading…
				</div>
			) : !tags || tags.length === 0 ? (
				<EmptyState
					icon={TagIcon}
					title="No tags yet"
					description="Tags group projects so you can filter the project list by them."
					action={permissions?.tag.create ? <HandleTag /> : undefined}
				/>
			) : (
				<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
					{tags.map((tag) => (
						<div
							key={tag.tagId}
							className="flex min-h-12 items-center justify-between gap-4 py-2"
						>
							<div className="flex min-w-0 items-center gap-3">
								<TagBadge name={tag.name} color={tag.color} />
								{tag.color && (
									<span className="font-mono text-[13px] text-muted-foreground">
										{tag.color}
									</span>
								)}
							</div>
							<div className="flex shrink-0 items-center gap-1">
								{permissions?.tag.update && <HandleTag tagId={tag.tagId} />}
								{permissions?.tag.delete && (
									<DialogAction
										title="Delete tag"
										description={`Are you sure you want to delete the tag "${tag.name}"? This will remove the tag from all projects. This action cannot be undone.`}
										type="destructive"
										onClick={async () => {
											await deleteTag({ tagId: tag.tagId })
												.then(async () => {
													await utils.tag.all.invalidate();
													toast.success("Tag deleted");
												})
												.catch(() => {
													toast.error("Error deleting tag");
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
		</PageContainer>
	);
};
