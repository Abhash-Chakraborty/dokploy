import copy from "copy-to-clipboard";
import { format, isPast } from "date-fns";
import { Loader2, MoreHorizontal, Users } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, SectionHeader } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { authClient } from "~/lib/auth-client";
import { withSensitiveVerification } from "~/lib/sensitive-action";
import { api } from "~/utils/api";
import { AddInvitation } from "./add-invitation";

export const ShowInvitations = () => {
	const { data, isPending, refetch } =
		api.organization.allInvitations.useQuery();

	const { mutateAsync: removeInvitation } =
		api.organization.removeInvitation.useMutation();

	return (
		<div className="flex w-full flex-col gap-4">
			<SectionHeader
				title="Invitations"
				description="Pending and past invitations to this organization."
				actions={<AddInvitation />}
			/>
			<div>
				{isPending ? (
					<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
						Loading…
					</div>
				) : (
					<>
						{data?.length === 0 ? (
							<EmptyState
								icon={Users}
								title="No invitations yet"
								description="Invite people by email to give them access to this organization."
							/>
						) : (
							<div>
								<Table className="[&_td:first-child]:pl-0 [&_th:first-child]:pl-0">
									<TableHeader>
										<TableRow>
											<TableHead>Email</TableHead>
											<TableHead>Role</TableHead>
											<TableHead>Status</TableHead>
											<TableHead>Expires</TableHead>
											<TableHead className="w-12">
												<span className="sr-only">Actions</span>
											</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{data?.map((invitation) => {
											const isExpired = isPast(new Date(invitation.expiresAt));
											return (
												<TableRow key={invitation.id}>
													<TableCell className="font-medium">
														{invitation.email}
													</TableCell>
													<TableCell>
														<Badge
															variant={
																invitation.role === "owner"
																	? "default"
																	: "secondary"
															}
														>
															{invitation.role}
														</Badge>
													</TableCell>
													<TableCell>
														<Badge
															variant={
																invitation.status === "pending"
																	? "secondary"
																	: invitation.status === "canceled"
																		? "destructive"
																		: "default"
															}
														>
															{invitation.status}
														</Badge>
													</TableCell>
													<TableCell className="text-muted-foreground">
														{format(new Date(invitation.expiresAt), "PPpp")}{" "}
														{isExpired ? (
															<span className="text-muted-foreground">
																(expired)
															</span>
														) : null}
													</TableCell>

													<TableCell className="text-right">
														<DropdownMenu>
															<DropdownMenuTrigger asChild>
																<Button variant="ghost" size="icon">
																	<span className="sr-only">Open menu</span>
																	<MoreHorizontal className="h-4 w-4" />
																</Button>
															</DropdownMenuTrigger>
															<DropdownMenuContent align="end">
																<DropdownMenuLabel>Actions</DropdownMenuLabel>
																{!isExpired && (
																	<>
																		{invitation.status === "pending" && (
																			<DropdownMenuItem
																				className="w-full cursor-pointer"
																				onSelect={() => {
																					copy(
																						`${origin}/invitation?token=${invitation.id}`,
																					);
																					toast.success(
																						"Invitation link copied",
																					);
																				}}
																			>
																				Copy invitation
																			</DropdownMenuItem>
																		)}

																		{invitation.status === "pending" && (
																			<DropdownMenuItem
																				className="w-full cursor-pointer"
																				onSelect={async () => {
																					const result =
																						await withSensitiveVerification(
																							() =>
																								authClient.organization.cancelInvitation(
																									{
																										invitationId: invitation.id,
																									},
																								),
																						);

																					if (result.error) {
																						toast.error(result.error.message);
																					} else {
																						toast.success("Invitation deleted");
																						refetch();
																					}
																				}}
																			>
																				Cancel invitation
																			</DropdownMenuItem>
																		)}
																	</>
																)}
																<DropdownMenuItem
																	className="w-full cursor-pointer"
																	onSelect={async () => {
																		await removeInvitation({
																			invitationId: invitation.id,
																		}).then(() => {
																			refetch();
																			toast.success("Invitation removed");
																		});
																	}}
																>
																	Remove invitation
																</DropdownMenuItem>
															</DropdownMenuContent>
														</DropdownMenu>
													</TableCell>
												</TableRow>
											);
										})}
									</TableBody>
								</Table>
							</div>
						)}
					</>
				)}
			</div>
		</div>
	);
};
