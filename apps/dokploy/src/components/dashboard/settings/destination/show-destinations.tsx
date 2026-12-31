import { FolderUp, KeyRound, Lock, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DestinationEncryption } from "~/components/abhash/backups/destination-encryption";
import { HostRoleSwitch } from "~/components/abhash/backups/host-role-switch";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState } from "~/components/shared/layout";
import {
	PageContainer,
	PageHeader,
	SectionHeader,
} from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { RecordGridSkeleton, RecordTile } from "../record-tile";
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
	const { data: me } = api.user.get.useQuery();
	const isAdmin = me?.role === "owner" || me?.role === "admin";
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
				<RecordGridSkeleton />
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
				<Bento>
					{data?.map((destination) => (
						<RecordTile
							key={destination.destinationId}
							icon={FolderUp}
							title={
								<span className="flex items-center gap-1.5">
									<span className="truncate">{destination.name}</span>
									{destination.ageEncryption ? (
										<KeyRound
											className="size-3.5 shrink-0 text-muted-foreground"
											aria-label="Encrypted with age"
										/>
									) : (
										destination.encryptionEnabled && (
											<Lock
												className="size-3.5 shrink-0 text-muted-foreground"
												aria-label="Encrypted"
											/>
										)
									)}
								</span>
							}
							meta={`Created ${new Date(destination.createdAt).toLocaleDateString()}`}
							actions={
								<>
									{isAdmin && (
										<DestinationEncryption
											destinationId={destination.destinationId}
											onSaved={() => refetch()}
										/>
									)}
									{permissions?.destination.create && (
										<HandleDestinations
											destinationId={destination.destinationId}
										/>
									)}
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
								</>
							}
						/>
					))}
					<HostRoleSwitch />
				</Bento>
			)}
		</PageContainer>
	);
};
