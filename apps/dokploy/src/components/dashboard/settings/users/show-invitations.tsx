import copy from "copy-to-clipboard";
import { format, isPast } from "date-fns";
import { MoreHorizontal, Users } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useScopeNames } from "~/components/abhash/access/grants-editor";
import { LeftoverAccountActions } from "~/components/abhash/access/sign-in-recovery";
import type { InviteResultInput } from "~/components/abhash/invites/invite-result";
import { InviteResultDialog } from "~/components/abhash/invites/invite-result-dialog";
import { EmptyState, SectionHeader } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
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
	const carriesAccess = !!data?.some((invitation) => invitation.access);
	const { data: me } = api.user.get.useQuery();
	const { data: scopes } = api.access.scopes.useQuery(undefined, {
		enabled: carriesAccess && (me?.role === "owner" || me?.role === "admin"),
	});
	const { data: bindingRoles } = api.access.roles.useQuery(undefined, {
		enabled: carriesAccess,
	});
	const scopeName = useScopeNames(scopes);
	const [shown, setShown] = useState<InviteResultInput | null>(null);

	const describeAccess = (access: {
		role: string;
		scopes: { type: "project" | "environment"; id: string }[];
	}) => {
		const role =
			bindingRoles?.find((r) => r.role === access.role)?.label ?? access.role;
		const where = scopes
			? access.scopes.map((scope) => scopeName(scope.type, scope.id)).join(", ")
			: `${access.scopes.length} ${access.scopes.length === 1 ? "place" : "places"}`;
		return `${role} on ${where}`;
	};

	return (
		<div className="flex w-full flex-col gap-4">
			<InviteResultDialog
				invitation={shown}
				onOpenChange={(next) => {
					if (!next) setShown(null);
				}}
			/>
			<SectionHeader
				title="Invitations"
				description="Pending and past invitations to this organization."
				actions={<AddInvitation />}
			/>
			<div>
				{isPending ? (
					<ListSkeleton rowHeight={56} />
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
													<TableCell className="max-w-72">
														<p className="truncate font-medium">
															{invitation.email}
														</p>
														{invitation.access && (
															<p className="truncate text-xs text-muted-foreground">
																{describeAccess(invitation.access)}
															</p>
														)}
														{invitation.account === "leftover" && (
															<p className="truncate text-xs text-amber-600 dark:text-amber-400">
																Has an old account with no organization
															</p>
														)}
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
														{invitation.external && (
															<Badge variant="orange" className="ml-1">
																External
															</Badge>
														)}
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
															<DropdownMenuContent align="end" className="w-64">
																<DropdownMenuLabel>Actions</DropdownMenuLabel>
																{!isExpired && (
																	<>
																		{invitation.status === "pending" && (
																			<DropdownMenuItem
																				className="w-full cursor-pointer"
																				onSelect={() =>
																					setShown({
																						id: invitation.id,
																						email: invitation.email,
																						role: invitation.role ?? "member",
																						expiresAt: invitation.expiresAt,
																						access: invitation.access,
																					})
																				}
																			>
																				Show link
																			</DropdownMenuItem>
																		)}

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
																{invitation.account === "leftover" &&
																	(me?.role === "owner" ||
																		me?.role === "admin") && (
																		<>
																			<DropdownMenuSeparator />
																			<LeftoverAccountActions
																				invitationId={invitation.id}
																				email={invitation.email}
																				onChanged={refetch}
																			/>
																			<DropdownMenuSeparator />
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
