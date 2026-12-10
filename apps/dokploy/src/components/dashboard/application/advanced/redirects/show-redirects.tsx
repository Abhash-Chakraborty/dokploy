import { Split, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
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
import { HandleRedirect } from "./handle-redirect";

interface Props {
	applicationId: string;
}

export const ShowRedirects = ({ applicationId }: Props) => {
	const { data, refetch } = api.application.one.useQuery(
		{
			applicationId,
		},
		{ enabled: !!applicationId },
	);

	const { mutateAsync: deleteRedirect, isPending: isRemoving } =
		api.redirects.delete.useMutation();

	const utils = api.useUtils();

	return (
		<Card>
			<CardHeader>
				<CardTitle>Redirects</CardTitle>
				<CardDescription>
					Redirect requests to this application with regex rules.
				</CardDescription>
				<CardAction>
					{data && data?.redirects.length > 0 && (
						<HandleRedirect applicationId={applicationId}>
							Add redirect
						</HandleRedirect>
					)}
				</CardAction>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{data?.redirects.length === 0 ? (
					<EmptyState
						icon={Split}
						title="No redirects"
						description="Redirect requests that match a pattern to another URL."
						action={
							<HandleRedirect applicationId={applicationId}>
								Add redirect
							</HandleRedirect>
						}
					/>
				) : (
					<div className="flex flex-col">
						<div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5.5rem_5rem] gap-4 border-b border-border/70 pb-2 text-xs font-medium text-muted-foreground">
							<span>Regex</span>
							<span>Replacement</span>
							<span>Permanent</span>
							<span className="sr-only">Actions</span>
						</div>
						<div className="flex flex-col divide-y divide-border/70">
							{data?.redirects.map((redirect) => (
								<div
									key={redirect.redirectId}
									className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5.5rem_5rem] items-center gap-4 py-2.5"
								>
									<span className="truncate font-mono text-[13px]">
										{redirect.regex}
									</span>
									<span className="truncate font-mono text-[13px]">
										{redirect.replacement}
									</span>
									<span className="text-[13px] text-muted-foreground">
										{redirect.permanent ? "Yes" : "No"}
									</span>
									<div className="flex flex-row justify-end gap-1">
										<HandleRedirect
											redirectId={redirect.redirectId}
											applicationId={applicationId}
										/>

										<DialogAction
											title="Delete redirect"
											description="Are you sure you want to delete this redirect?"
											type="destructive"
											onClick={async () => {
												await deleteRedirect({
													redirectId: redirect.redirectId,
												})
													.then(() => {
														refetch();
														utils.application.readTraefikConfig.invalidate({
															applicationId,
														});
														toast.success("Redirect deleted successfully");
													})
													.catch(() => {
														toast.error("Error deleting redirect");
													});
											}}
										>
											<Button
												variant="ghost"
												size="icon"
												className="hover:text-destructive"
												aria-label="Delete redirect"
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
