import { formatDistanceToNow } from "date-fns";
import { KeyRound, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { RecordGridSkeleton, RecordTile } from "../record-tile";
import { HandleSSHKeys } from "./handle-ssh-keys";

export const ShowDestinations = () => {
	const { data, isPending, refetch } = api.sshKey.all.useQuery();
	const { mutateAsync, isPending: isRemoving } =
		api.sshKey.remove.useMutation();
	const { data: permissions } = api.user.getPermissions.useQuery();

	return (
		<PageContainer>
			<PageHeader
				title="SSH keys"
				description="Keys Dokploy uses to reach your servers and private Git repositories."
				actions={permissions?.sshKeys.create ? <HandleSSHKeys /> : undefined}
			/>

			{isPending ? (
				<RecordGridSkeleton />
			) : data?.length === 0 ? (
				<EmptyState
					icon={KeyRound}
					title="No SSH keys yet"
					description="Add a key to connect to remote servers and clone private repositories."
					action={permissions?.sshKeys.create ? <HandleSSHKeys /> : undefined}
				/>
			) : (
				<Bento>
					{data?.map((sshKey) => (
						<RecordTile
							key={sshKey.sshKeyId}
							icon={KeyRound}
							title={sshKey.name}
							meta={`Created ${formatDistanceToNow(new Date(sshKey.createdAt), {
								addSuffix: true,
							})}`}
							actions={
								<>
									<HandleSSHKeys sshKeyId={sshKey.sshKeyId} />
									{permissions?.sshKeys.delete && (
										<DialogAction
											title="Delete SSH key"
											description="Are you sure you want to delete this SSH key?"
											type="destructive"
											onClick={async () => {
												await mutateAsync({ sshKeyId: sshKey.sshKeyId })
													.then(() => {
														toast.success("SSH key deleted");
														refetch();
													})
													.catch(() => {
														toast.error("Error deleting SSH key");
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
						>
							{sshKey.description && (
								<p className="line-clamp-2 text-[13px] leading-5 text-muted-foreground">
									{sshKey.description}
								</p>
							)}
						</RecordTile>
					))}
				</Bento>
			)}
		</PageContainer>
	);
};
