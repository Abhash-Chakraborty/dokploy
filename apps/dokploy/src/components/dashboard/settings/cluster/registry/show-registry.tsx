import { Package, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { RecordGridSkeleton, RecordTile } from "../../record-tile";
import { HandleRegistry } from "./handle-registry";

export const ShowRegistry = () => {
	const { mutateAsync, isPending: isRemoving } =
		api.registry.remove.useMutation();
	const { data, isPending, refetch } = api.registry.all.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();

	return (
		<PageContainer>
			<PageHeader
				title="Docker registries"
				description="Registries Dokploy pulls private images from and pushes builds to."
				actions={permissions?.registry.create ? <HandleRegistry /> : undefined}
			/>

			{isPending ? (
				<RecordGridSkeleton />
			) : data?.length === 0 ? (
				<EmptyState
					icon={Package}
					title="No registries yet"
					description="Add a registry to pull private images and push the images Dokploy builds."
					action={permissions?.registry.create ? <HandleRegistry /> : undefined}
				/>
			) : (
				<Bento>
					{data?.map((registry) => (
						<RecordTile
							key={registry.registryId}
							icon={Package}
							title={registry.registryName}
							meta={
								registry.registryUrl ? (
									<span className="font-mono">{registry.registryUrl}</span>
								) : undefined
							}
							actions={
								<>
									{permissions?.registry.create && (
										<HandleRegistry registryId={registry.registryId} />
									)}
									{permissions?.registry.delete && (
										<DialogAction
											title="Delete registry"
											description="Are you sure you want to delete this registry configuration?"
											type="destructive"
											onClick={async () => {
												await mutateAsync({ registryId: registry.registryId })
													.then(() => {
														toast.success(
															"Registry configuration deleted successfully",
														);
														refetch();
													})
													.catch(() => {
														toast.error(
															"Error deleting registry configuration",
														);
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
