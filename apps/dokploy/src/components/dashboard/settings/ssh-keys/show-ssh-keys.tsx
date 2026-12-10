import { formatDistanceToNow } from "date-fns";
import { KeyRound, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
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
				<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Loading…
				</div>
			) : data?.length === 0 ? (
				<EmptyState
					icon={KeyRound}
					title="No SSH keys yet"
					description="Add a key to connect to remote servers and clone private repositories."
					action={permissions?.sshKeys.create ? <HandleSSHKeys /> : undefined}
				/>
			) : (
				<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
					{data?.map((sshKey) => (
						<div
							key={sshKey.sshKeyId}
							className="flex min-h-14 items-center justify-between gap-4 py-2"
						>
							<div className="flex min-w-0 flex-col gap-0.5">
								<span className="truncate text-sm font-medium">
									{sshKey.name}
								</span>
								<span className="truncate text-[13px] text-muted-foreground">
									{sshKey.description ? `${sshKey.description} · ` : ""}
									Created{" "}
									{formatDistanceToNow(new Date(sshKey.createdAt), {
										addSuffix: true,
									})}
								</span>
							</div>

							<div className="flex shrink-0 items-center gap-1">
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
							</div>
						</div>
					))}
				</div>
			)}
		</PageContainer>
	);
};
