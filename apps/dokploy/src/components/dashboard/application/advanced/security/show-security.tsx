import { LockKeyhole, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { CredentialValue } from "~/components/shared/toggle-visibility-input";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { api } from "~/utils/api";
import { HandleSecurity } from "./handle-security";

interface Props {
	applicationId: string;
}

export const ShowSecurity = ({ applicationId }: Props) => {
	const { data, refetch } = api.application.one.useQuery(
		{
			applicationId,
		},
		{ enabled: !!applicationId },
	);

	const { mutateAsync: deleteSecurity, isPending: isRemoving } =
		api.security.delete.useMutation();

	const utils = api.useUtils();
	return (
		<Card>
			<CardHeader>
				<CardTitle>Security</CardTitle>
				<CardDescription>
					Protect the application with HTTP basic auth.
				</CardDescription>
				<CardAction>
					{data && data?.security.length > 0 && (
						<HandleSecurity applicationId={applicationId}>
							Add user
						</HandleSecurity>
					)}
				</CardAction>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{data?.security.length === 0 ? (
					<EmptyState
						icon={LockKeyhole}
						title="No basic auth users"
						description="Ask for a username and password before the application loads."
						action={
							<HandleSecurity applicationId={applicationId}>
								Add user
							</HandleSecurity>
						}
					/>
				) : (
					<div className="flex flex-col">
						<div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem] gap-4 border-b border-border/70 pb-2 text-xs font-medium text-muted-foreground">
							<span>Username</span>
							<span>Password</span>
							<span className="sr-only">Actions</span>
						</div>
						<div className="flex flex-col divide-y divide-border/70">
							{data?.security.map((security) => (
								<div
									key={security.securityId}
									className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem] items-center gap-4 py-2.5"
								>
									<span className="truncate font-mono text-[13px]">
										{security.username}
									</span>
									<CredentialValue secret value={security.password} />
									<div className="flex flex-row justify-end gap-1">
										<HandleSecurity
											securityId={security.securityId}
											applicationId={applicationId}
										/>
										<DialogAction
											title="Delete user"
											description="Are you sure you want to delete this user?"
											type="destructive"
											onClick={async () => {
												await deleteSecurity({
													securityId: security.securityId,
												})
													.then(() => {
														refetch();
														utils.application.readTraefikConfig.invalidate({
															applicationId,
														});
														toast.success("Security deleted successfully");
													})
													.catch(() => {
														toast.error("Error deleting security");
													});
											}}
										>
											<Button
												variant="ghost"
												size="icon"
												className="hover:text-destructive"
												aria-label="Delete user"
												isLoading={isRemoving}
											>
												<Trash2 className="size-4" />
											</Button>
										</DialogAction>
									</div>
								</div>
							))}
						</div>
					</div>
				)}
			</CardContent>
		</Card>
	);
};
