import { TagIcon, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { TagBadge } from "~/components/shared/tag-badge";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { RecordGridSkeleton, RecordTile } from "../record-tile";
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
				<RecordGridSkeleton tileHeight={66} />
			) : !tags || tags.length === 0 ? (
				<EmptyState
					icon={TagIcon}
					title="No tags yet"
					description="Tags group projects so you can filter the project list by them."
					action={permissions?.tag.create ? <HandleTag /> : undefined}
				/>
			) : (
				<Bento>
					{tags.map((tag) => (
						<RecordTile
							key={tag.tagId}
							className="justify-center"
							title={<TagBadge name={tag.name} color={tag.color} />}
							meta={
								tag.color ? (
									<span className="font-mono">{tag.color}</span>
								) : undefined
							}
							actions={
								<>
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
								</>
							}
						/>
					))}
				</Bento>
			)}
		</PageContainer>
	);
};
