import { FolderUp, Loader2, Lock, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import {
	PageContainer,
	PageHeader,
	SectionHeader,
} from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { HandleDestinations } from "./handle-destinations";

export const ShowDestinations = ({
	embedded = false,
}: {
	embedded?: boolean;
}) => {
	const { data, isPending, refetch } = api.destination.all.useQuery();
	const { mutateAsync, isPending: isRemoving } =
		api.destination.remove.useMutation();
	const { data: permissions } = api.user.getPermissions.useQuery();
	return (
		<PageContainer>
			{embedded ? (
				<SectionHeader
					title="S3 storage"
					description="Buckets that database dumps and volume backups are written to: AWS S3, Cloudflare R2, Wasabi, DigitalOcean Spaces and more."
					actions={
						permissions?.destination.create ? <HandleDestinations /> : undefined
					}
				/>
			) : (
				<PageHeader
					title="S3 destinations"
					description="AWS S3, Cloudflare R2, Wasabi, DigitalOcean Spaces and more."
					actions={
						permissions?.destination.create ? <HandleDestinations /> : undefined
					}
				/>
			)}

			{isPending ? (
				<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Loading…
				</div>
			) : data?.length === 0 ? (
				<EmptyState
					icon={FolderUp}
					title="No storage yet"
					description="Backups need somewhere to go. Add an S3-compatible bucket first."
					action={
						permissions?.destination.create ? <HandleDestinations /> : undefined
					}
				/>
			) : (
				<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
					{data?.map((destination) => (
						<div
							key={destination.destinationId}
							className="flex min-h-14 items-center justify-between gap-4 py-2"
						>
							<div className="flex min-w-0 flex-col gap-0.5">
								<span className="flex items-center gap-1.5 text-sm font-medium">
									{destination.name}
									{destination.encryptionEnabled && (
										<Lock
											className="size-3.5 text-muted-foreground"
											aria-label="Encrypted"
										/>
									)}
								</span>
								<span className="text-[13px] text-muted-foreground">
									Created {new Date(destination.createdAt).toLocaleDateString()}
								</span>
							</div>
							<div className="flex shrink-0 items-center gap-1">
								<HandleDestinations destinationId={destination.destinationId} />
								{permissions?.destination.delete && (
									<DialogAction
										title="Delete destination"
										description={
											destination.encryptionKey === null
												? "Are you sure you want to delete this destination?"
												: "This destination has an encryption key. Deleting it removes the only copy of the key stored in Dokploy, and encrypted backups cannot be restored without it. Make sure the key is stored elsewhere."
										}
										type="destructive"
										onClick={async () => {
											await mutateAsync({
												destinationId: destination.destinationId,
											})
												.then(() => {
													toast.success("Destination deleted");
													refetch();
												})
												.catch(() => {
													toast.error("Error deleting destination");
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
