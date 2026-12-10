import { Loader2, Package, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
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
				<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Loading…
				</div>
			) : data?.length === 0 ? (
				<EmptyState
					icon={Package}
					title="No registries yet"
					description="Add a registry to pull private images and push the images Dokploy builds."
					action={permissions?.registry.create ? <HandleRegistry /> : undefined}
				/>
			) : (
				<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
					{data?.map((registry) => (
						<div
							key={registry.registryId}
							className="flex min-h-14 items-center justify-between gap-4 py-2"
						>
							<div className="flex min-w-0 flex-col gap-0.5">
								<span className="truncate text-sm font-medium">
									{registry.registryName}
								</span>
								{registry.registryUrl && (
									<span className="truncate font-mono text-[13px] text-muted-foreground">
										{registry.registryUrl}
									</span>
								)}
							</div>

							<div className="flex shrink-0 items-center gap-1">
								<HandleRegistry registryId={registry.registryId} />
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
													toast.error("Error deleting registry configuration");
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
