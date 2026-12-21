import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import {
	Ban,
	Bot,
	CalendarClock,
	CalendarPlus,
	Crown,
	Fingerprint,
	KeyRound,
	Lock,
	LockOpen,
	MoreHorizontal,
	RotateCcw,
	ShieldCheck,
	UserCheck,
	UserMinus,
	UserRoundCog,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AddUserPermissions } from "~/components/dashboard/settings/users/add-permissions";
import { ChangeRole } from "~/components/dashboard/settings/users/change-role";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, StatTile } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Avatar, AvatarFallback, AvatarImage } from "~/components/ui/avatar";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Label } from "~/components/ui/label";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { api } from "~/utils/api";
import { EmailDomainsTile } from "./email-domains-tile";
import { ExternalDialog } from "./external-dialog";
import { MemberAccessSheet } from "./member-access-sheet";
import { MemberSignInItems } from "./sign-in-recovery";

const ROLE_VARIANT: Record<string, "default" | "secondary" | "outline"> = {
	owner: "default",
	admin: "secondary",
};

// Service accounts are members with a generated, undeliverable address.
const isAgentEmail = (email: string) => email.endsWith("@agents.invalid");

type Filter = "all" | "internal" | "external";

const FILTERS: { value: Filter; label: string }[] = [
	{ value: "all", label: "All" },
	{ value: "internal", label: "Internal" },
	{ value: "external", label: "External" },
];

const initials = (name: string, email: string) =>
	(name || email)
		.split(/[\s@.]+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((part) => part[0]?.toUpperCase())
		.join("");

export const MembersTab = () => {
	const utils = api.useUtils();
	const { data: members, isLoading } = api.access.members.list.useQuery();
	const { data: me } = api.user.get.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const { data: status } = api.access.status.useQuery();
	const suspend = api.access.members.suspend.useMutation();
	const reactivate = api.access.members.reactivate.useMutation();
	const pin = api.access.members.setRolePinned.useMutation();
	const removeMember = api.access.members.remove.useMutation();
	const transferOwnership = api.access.members.transferOwnership.useMutation();
	const extendExternal = api.access.members.extendExternal.useMutation();
	const makeInternal = api.access.members.makeInternal.useMutation();
	const [filter, setFilter] = useState<Filter>("all");
	const [reactivateOnExtend, setReactivateOnExtend] = useState(true);

	const isOwnerMe = me?.role === "owner";
	const isAdmin = isOwnerMe || me?.role === "admin";
	const canChangeRole = !!permissions?.member.update;
	const canRemove = !!permissions?.member.delete;

	const refresh = () =>
		Promise.all([
			utils.access.members.list.invalidate(),
			utils.user.all.invalidate(),
			utils.user.get.invalidate(),
			utils.access.emailPolicy.get.invalidate(),
		]);

	if (isLoading) {
		return <ListSkeleton rowHeight={56} columns={4} />;
	}

	const everyone = members ?? [];
	const agents = everyone.filter((m) => isAgentEmail(m.user.email)).length;
	const admins = everyone.filter(
		(m) => m.role === "owner" || m.role === "admin",
	).length;
	const suspendedCount = everyone.filter(
		(m) => !!m.suspension || !!m.user.banned,
	).length;
	const externalCount = everyone.filter((m) => !!m.external).length;
	const shown = everyone.filter((m) =>
		filter === "all" ? true : (filter === "external") === !!m.external,
	);

	return (
		<div className="flex flex-col gap-4">
			<Bento>
				<StatTile
					label="People"
					value={everyone.length - agents}
					hint={externalCount ? `${externalCount} external` : undefined}
				/>
				<StatTile label="Agents" value={agents} />
				<StatTile label="Owner and admins" value={admins} />
				<StatTile label="Suspended" value={suspendedCount} />
			</Bento>
			{externalCount > 0 && (
				<div
					role="radiogroup"
					aria-label="Show members"
					className="flex w-fit items-center gap-1 rounded-lg border border-border/70 bg-card/40 p-1"
				>
					{FILTERS.map((option) => (
						<Button
							key={option.value}
							role="radio"
							aria-checked={filter === option.value}
							size="sm"
							variant={filter === option.value ? "secondary" : "ghost"}
							className="h-7 px-3"
							onClick={() => setFilter(option.value)}
						>
							{option.label}
							<span className="text-xs text-muted-foreground tabular-nums">
								{option.value === "all"
									? everyone.length
									: option.value === "external"
										? externalCount
										: everyone.length - externalCount}
							</span>
						</Button>
					))}
				</div>
			)}
			<div className="overflow-x-auto">
				<Table>
					<TableHeader>
						<TableRow className="hover:bg-transparent">
							<TableHead className="pl-0">Member</TableHead>
							<TableHead>Role</TableHead>
							<TableHead className="hidden md:table-cell">Teams</TableHead>
							<TableHead className="hidden lg:table-cell">Status</TableHead>
							<TableHead className="hidden lg:table-cell">Joined</TableHead>
							<TableHead className="w-10 pr-0">
								<span className="sr-only">Actions</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{[...shown]
							.sort(
								(a, b) =>
									Number(isAgentEmail(a.user.email)) -
									Number(isAgentEmail(b.user.email)),
							)
							.map((m) => {
								const isSelf = m.userId === me?.user.id;
								const agent = isAgentEmail(m.user.email);
								const label =
									m.user.name || (agent ? "Unnamed agent" : m.user.email);
								const isOwner = m.role === "owner";
								const suspended = !!m.suspension || !!m.user.banned;
								const external = m.external;
								const endsOn = external?.expiresAt
									? format(new Date(external.expiresAt), "PP")
									: null;
								return (
									<TableRow
										key={m.memberId}
										className={suspended ? "opacity-60" : ""}
									>
										<TableCell className="pl-0">
											<div className="flex items-center gap-3">
												{agent ? (
													<span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
														<Bot className="size-4" />
													</span>
												) : (
													<Avatar className="size-8">
														<AvatarImage src={m.user.image ?? undefined} />
														<AvatarFallback className="text-xs">
															{initials(m.user.name, m.user.email)}
														</AvatarFallback>
													</Avatar>
												)}
												<div className="min-w-0">
													<p className="truncate text-sm font-medium">
														{label}
														{isSelf && (
															<span className="ml-1 text-xs text-muted-foreground">
																(you)
															</span>
														)}
													</p>
													{agent ? (
														<p className="truncate text-xs text-muted-foreground">
															Agent · acts through API keys
														</p>
													) : (
														m.user.name && (
															<p className="truncate text-xs text-muted-foreground">
																{m.user.email}
															</p>
														)
													)}
													{external && (
														<p className="truncate text-xs text-muted-foreground">
															{external.endedAt
																? `External access ended ${endsOn ?? ""}`
																: endsOn
																	? `External until ${endsOn}`
																	: "External, no end date"}
														</p>
													)}
												</div>
											</div>
										</TableCell>
										<TableCell>
											<div className="flex flex-wrap items-center gap-1">
												<Badge
													variant={ROLE_VARIANT[m.role] ?? "outline"}
													className="capitalize"
												>
													{m.role}
												</Badge>
												{external && (
													<Badge
														variant="orange"
														title={
															endsOn ? `External until ${endsOn}` : "External"
														}
													>
														External
													</Badge>
												)}
												{m.rolePinned && (
													<Lock
														className="size-3 text-muted-foreground"
														aria-label="Role locked: SSO sync will not change it"
													/>
												)}
												{m.roleSource !== "manual" && (
													<Badge
														variant="outline"
														className="text-[10px] uppercase"
													>
														{m.roleSource}
													</Badge>
												)}
											</div>
										</TableCell>
										<TableCell className="hidden md:table-cell">
											<div className="flex flex-wrap gap-1">
												{m.teams.length === 0 ? (
													<span className="text-xs text-muted-foreground">
														—
													</span>
												) : (
													m.teams.map((t) => (
														<Badge key={t.id} variant="secondary">
															{t.name}
														</Badge>
													))
												)}
											</div>
										</TableCell>
										<TableCell className="hidden lg:table-cell">
											<div className="flex items-center gap-1">
												{suspended ? (
													<Badge variant="destructive">Suspended</Badge>
												) : external &&
													(external.endedAt ||
														(external.expiresAt &&
															new Date(external.expiresAt) <= new Date())) ? (
													<Badge variant="orange">Access ended</Badge>
												) : (
													<Badge variant="outline">Active</Badge>
												)}
												{m.user.twoFactorEnabled && (
													<Badge
														variant="outline"
														title="Authenticator app set up"
													>
														<KeyRound className="size-3" />
														2FA
													</Badge>
												)}
												{m.hasPasskey && (
													<Badge variant="outline" title="Has a passkey">
														<Fingerprint className="size-3" />
														Passkey
													</Badge>
												)}
												{!agent &&
													!m.user.twoFactorEnabled &&
													!m.hasPasskey && (
														<Badge
															variant="outline"
															className="text-muted-foreground"
															title="No authenticator app or passkey"
														>
															No 2FA
														</Badge>
													)}
											</div>
										</TableCell>
										<TableCell className="hidden text-sm text-muted-foreground lg:table-cell">
											{format(new Date(m.createdAt), "PP")}
										</TableCell>
										<TableCell className="pr-0 text-right">
											{isOwner || isSelf || !isAdmin ? (
												<MemberAccessSheet
													userId={m.userId}
													memberId={m.memberId}
													apiKeysOff={m.apiKeysOff}
													name={m.user.name}
													email={m.user.email}
													role={m.role}
													teams={m.teams}
													canEdit={false}
												>
													<Button
														variant="ghost"
														size="icon"
														aria-label="View access"
													>
														<ShieldCheck className="size-4" />
													</Button>
												</MemberAccessSheet>
											) : (
												<DropdownMenu>
													<DropdownMenuTrigger asChild>
														<Button
															variant="ghost"
															size="icon"
															aria-label="Member actions"
														>
															<MoreHorizontal className="size-4" />
														</Button>
													</DropdownMenuTrigger>
													<DropdownMenuContent align="end" className="w-56">
														<DropdownMenuLabel className="truncate font-normal normal-case text-muted-foreground">
															{m.user.email}
														</DropdownMenuLabel>
														<MemberAccessSheet
															userId={m.userId}
															memberId={m.memberId}
															apiKeysOff={m.apiKeysOff}
															name={m.user.name}
															email={m.user.email}
															role={m.role}
															teams={m.teams}
															canEdit
														>
															<DropdownMenuItem
																onSelect={(e) => e.preventDefault()}
															>
																<ShieldCheck className="size-4" />
																Manage access
															</DropdownMenuItem>
														</MemberAccessSheet>
														{canChangeRole && (
															<ChangeRole
																memberId={m.memberId}
																currentRole={m.role}
																userEmail={m.user.email}
															/>
														)}
														{!status?.rbacV2 && canChangeRole && (
															<AddUserPermissions
																userId={m.userId}
																role={m.role}
															/>
														)}
														{agent ? (
															<DropdownMenuItem asChild>
																<Link to="/dashboard/settings/agents">
																	<Bot className="size-4" />
																	<div className="flex flex-col">
																		<span>Open in Agents</span>
																		<span className="text-xs text-muted-foreground">
																			Keys, pause, rename or delete
																		</span>
																	</div>
																</Link>
															</DropdownMenuItem>
														) : (
															<>
																{external ? (
																	<>
																		<ExternalDialog
																			memberId={m.memberId}
																			userId={m.userId}
																			label={label}
																			current={external}
																			onSaved={refresh}
																		>
																			<DropdownMenuItem
																				onSelect={(e) => e.preventDefault()}
																			>
																				<CalendarClock className="size-4" />
																				Set end date and sponsor
																			</DropdownMenuItem>
																		</ExternalDialog>
																		<DialogAction
																			title={`Extend ${label}'s access by 30 days?`}
																			description={
																				suspended
																					? "Their account is suspended, so the new end date alone won't let them back in."
																					: `The end date moves 30 days past ${endsOn ?? "today"}.`
																			}
																			type="default"
																			extra={
																				suspended ? (
																					<div className="flex items-center gap-2 text-sm">
																						<Checkbox
																							id={`reactivate-${m.memberId}`}
																							checked={reactivateOnExtend}
																							onCheckedChange={(on) =>
																								setReactivateOnExtend(
																									on === true,
																								)
																							}
																						/>
																						<Label
																							htmlFor={`reactivate-${m.memberId}`}
																						>
																							Reactivate their account too
																						</Label>
																					</div>
																				) : undefined
																			}
																			onClick={async () => {
																				await extendExternal
																					.mutateAsync({
																						memberId: m.memberId,
																						reactivate: reactivateOnExtend,
																					})
																					.then(async (result) => {
																						await refresh();
																						toast.success(
																							`Access extended to ${format(new Date(result.expiresAt), "PP")}`,
																						);
																					})
																					.catch((error: Error) =>
																						toast.error(error.message),
																					);
																			}}
																		>
																			<DropdownMenuItem
																				onSelect={(e) => e.preventDefault()}
																			>
																				<CalendarPlus className="size-4" />
																				Extend 30 days
																			</DropdownMenuItem>
																		</DialogAction>
																		<DialogAction
																			title={`Make ${label} internal?`}
																			description="Their end date goes away and their role applies in full again, including organization-wide access."
																			type="default"
																			onClick={async () => {
																				await makeInternal
																					.mutateAsync({ memberId: m.memberId })
																					.then(async () => {
																						await refresh();
																						toast.success(
																							"Now an internal member",
																						);
																					})
																					.catch((error: Error) =>
																						toast.error(error.message),
																					);
																			}}
																		>
																			<DropdownMenuItem
																				onSelect={(e) => e.preventDefault()}
																			>
																				<UserCheck className="size-4" />
																				Make internal
																			</DropdownMenuItem>
																		</DialogAction>
																	</>
																) : (
																	m.role !== "admin" && (
																		<ExternalDialog
																			memberId={m.memberId}
																			userId={m.userId}
																			label={label}
																			current={null}
																			onSaved={refresh}
																		>
																			<DropdownMenuItem
																				onSelect={(e) => e.preventDefault()}
																			>
																				<UserRoundCog className="size-4" />
																				<div className="flex flex-col">
																					<span>Mark as external</span>
																					<span className="text-xs text-muted-foreground">
																						Granted projects only, with an end
																						date
																					</span>
																				</div>
																			</DropdownMenuItem>
																		</ExternalDialog>
																	)
																)}
																<DropdownMenuItem
																	onSelect={async () => {
																		await pin
																			.mutateAsync({
																				memberId: m.memberId,
																				pinned: !m.rolePinned,
																			})
																			.then(refresh)
																			.catch((error: Error) =>
																				toast.error(error.message),
																			);
																	}}
																>
																	{m.rolePinned ? (
																		<LockOpen className="size-4" />
																	) : (
																		<Lock className="size-4" />
																	)}
																	<div className="flex flex-col">
																		<span>
																			{m.rolePinned
																				? "Unlock role"
																				: "Lock role"}
																		</span>
																		<span className="text-xs text-muted-foreground">
																			{m.rolePinned
																				? "SSO groups can change it again"
																				: "SSO groups won't change it"}
																		</span>
																	</div>
																</DropdownMenuItem>
																{isOwnerMe && !suspended && !external && (
																	<DialogAction
																		title={`Make ${label} the owner?`}
																		description="They get full control of this organization, including billing and deleting it. You stay on as an admin, and only the new owner can undo this."
																		type="destructive"
																		onClick={async () => {
																			await transferOwnership
																				.mutateAsync({ memberId: m.memberId })
																				.then(async () => {
																					await refresh();
																					toast.success(
																						"Ownership transferred",
																					);
																				})
																				.catch((error: Error) =>
																					toast.error(error.message),
																				);
																		}}
																	>
																		<DropdownMenuItem
																			onSelect={(e) => e.preventDefault()}
																		>
																			<Crown className="size-4" />
																			Make owner
																		</DropdownMenuItem>
																	</DialogAction>
																)}
																{isAdmin &&
																	(isOwnerMe || m.role !== "admin") && (
																		<>
																			<DropdownMenuSeparator />
																			<MemberSignInItems
																				memberId={m.memberId}
																				label={label}
																				hasAuthenticator={
																					!!m.user.twoFactorEnabled
																				}
																				hasPasskey={m.hasPasskey}
																				onChanged={refresh}
																			/>
																		</>
																	)}
																<DropdownMenuSeparator />
																{suspended ? (
																	<DropdownMenuItem
																		onSelect={async () => {
																			await reactivate
																				.mutateAsync({ userId: m.userId })
																				.then(async () => {
																					await refresh();
																					toast.success("Member reactivated");
																				})
																				.catch((error: Error) =>
																					toast.error(error.message),
																				);
																		}}
																	>
																		<RotateCcw className="size-4" />
																		Reactivate
																	</DropdownMenuItem>
																) : (
																	<DialogAction
																		title={`Suspend ${label}?`}
																		description="They are signed out everywhere, cannot sign in, and their API keys stop working until reactivated. Nothing is deleted."
																		type="destructive"
																		onClick={async () => {
																			await suspend
																				.mutateAsync({ userId: m.userId })
																				.then(async () => {
																					await refresh();
																					toast.success("Member suspended");
																				})
																				.catch((error: Error) =>
																					toast.error(error.message),
																				);
																		}}
																	>
																		<DropdownMenuItem
																			onSelect={(e) => e.preventDefault()}
																		>
																			<Ban className="size-4" />
																			Suspend
																		</DropdownMenuItem>
																	</DialogAction>
																)}
																{canRemove && (
																	<DialogAction
																		title={`Remove ${label}?`}
																		description="They lose access to this organization. If they belong to no other organization, their account is deleted too, so a new invitation starts them fresh."
																		type="destructive"
																		onClick={async () => {
																			await removeMember
																				.mutateAsync({ memberId: m.memberId })
																				.then(async (result) => {
																					await refresh();
																					if (result.accountError) {
																						toast.warning(
																							"Member removed, but their account could not be deleted",
																							{
																								description:
																									result.accountError,
																							},
																						);
																					} else {
																						toast.success(
																							result.accountDeleted
																								? "Member removed and their account deleted"
																								: "Member removed; their account stays for their other organizations",
																						);
																					}
																				})
																				.catch((error: Error) =>
																					toast.error(error.message),
																				);
																		}}
																	>
																		<DropdownMenuItem
																			className="text-destructive focus:text-destructive"
																			onSelect={(e) => e.preventDefault()}
																		>
																			<UserMinus className="size-4" />
																			Remove from organization
																		</DropdownMenuItem>
																	</DialogAction>
																)}
															</>
														)}
													</DropdownMenuContent>
												</DropdownMenu>
											)}
										</TableCell>
									</TableRow>
								);
							})}
					</TableBody>
				</Table>
			</div>
			{isAdmin && (
				<Bento>
					<EmailDomainsTile />
				</Bento>
			)}
		</div>
	);
};
