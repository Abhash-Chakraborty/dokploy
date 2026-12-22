import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import { Bell, Building2, CheckCheck, Settings } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Button } from "~/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { useSidebar } from "~/components/ui/sidebar";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { authClient } from "~/lib/auth-client";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { InboxList, InboxSection, useInbox } from "./inbox-list";

export const NotificationBell = ({
	isCollapsed,
	onJoined,
}: {
	isCollapsed: boolean;
	onJoined: () => Promise<unknown>;
}) => {
	const { isMobile } = useSidebar();
	const [open, setOpen] = useState(false);
	const [filter, setFilter] = useState("all");
	const utils = api.useUtils();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: auth } = api.user.get.useQuery();
	// The settings page sends plain members back to Home.
	const canOpenSettings = !!auth && auth.role !== "member";
	const { data: inbox } = useInbox();
	const { data: invitations, refetch: refetchInvitations } =
		api.user.getInvitations.useQuery();
	const { data: transfer } = api.ownershipTransfer.incoming.useQuery(
		undefined,
		{ enabled: isCloud === false },
	);
	const markAll = api.inbox.markRead.useMutation({
		onSuccess: () => utils.inbox.list.invalidate(),
		onError: (error) => toast.error(error.message),
	});

	const unread = inbox?.unread ?? 0;
	const waiting = (invitations?.length ?? 0) + (transfer ? 1 : 0);
	const count = waiting + unread;

	const pinned =
		waiting > 0 ? (
			<InboxSection title="Waiting for your answer">
				{transfer && (
					<li>
						<Link
							to="/ownership-transfer"
							data-inbox-row
							onClick={() => setOpen(false)}
							className="flex items-start gap-3 px-4 py-3 outline-none hover:bg-accent focus-visible:bg-accent"
						>
							<InviteText
								title="Instance ownership transfer"
								detail={`From ${transfer.fromUser.email} · expires ${format(new Date(transfer.expiresAt), "PP")}`}
							/>
						</Link>
					</li>
				)}
				{invitations?.map((invitation) => (
					<li key={invitation.id} className="flex items-start gap-3 px-4 py-3">
						<InviteText
							title={`Join ${invitation.organization?.name ?? "an organization"}`}
							detail={`As ${invitation.role} · expires ${format(new Date(invitation.expiresAt), "PP")}`}
						/>
						<DialogAction
							title="Accept the invitation?"
							description={`You join ${invitation.organization?.name ?? "the organization"} as ${invitation.role}.`}
							type="default"
							onClick={async () => {
								const { error } =
									await authClient.organization.acceptInvitation({
										invitationId: invitation.id,
									});
								if (error) {
									toast.error(error.message || "Error accepting invitation");
									return;
								}
								toast.success("Invitation accepted");
								await refetchInvitations();
								await onJoined();
							}}
						>
							<Button size="sm" className="shrink-0">
								Accept
							</Button>
						</DialogAction>
					</li>
				))}
			</InboxSection>
		) : undefined;

	return (
		// Modal on phones: the sidebar is a sheet there and blocks scrolling outside itself.
		<Popover open={open} onOpenChange={setOpen} modal={isMobile}>
			<PopoverTrigger asChild>
				<Button
					variant="ghost"
					size="icon"
					aria-label={
						count > 0 ? `Notifications (${count} new)` : "Notifications"
					}
					className={cn("relative", isCollapsed && "mx-auto h-8 w-8 p-1.5")}
				>
					<Bell className="size-4" />
					{count > 0 && (
						<span className="absolute top-0 right-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium text-primary-foreground tabular-nums">
							{count > 99 ? "99+" : count}
						</span>
					)}
				</Button>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				side={isMobile ? "bottom" : "right"}
				sideOffset={8}
				collisionPadding={12}
				aria-label="Notifications"
				className="max-h-[min(40rem,var(--radix-popover-content-available-height))] w-[26rem] max-w-[calc(100vw-1.5rem)] gap-0 overflow-hidden rounded-xl border border-foreground/20 p-0"
			>
				<div className="flex shrink-0 flex-col gap-3 border-b border-foreground/10 px-4 py-3">
					<div className="flex h-8 items-center gap-1">
						<h2 className="mr-auto text-sm font-semibold">Notifications</h2>
						{unread > 0 && (
							<Button
								variant="ghost"
								size="sm"
								onClick={() => markAll.mutate({})}
								isLoading={markAll.isPending}
							>
								<CheckCheck className="size-3.5" />
								Mark all read
							</Button>
						)}
						{canOpenSettings && (
							<Button
								asChild
								variant="ghost"
								size="icon-sm"
								aria-label="Notification settings"
								title="Notification settings"
							>
								<Link
									to="/dashboard/settings/notifications"
									onClick={() => setOpen(false)}
								>
									<Settings className="size-4" />
								</Link>
							</Button>
						)}
					</div>
					<Tabs value={filter} onValueChange={setFilter}>
						<TabsList variant="segmented">
							<TabsTrigger value="all">All</TabsTrigger>
							<TabsTrigger value="unread">
								Unread{unread > 0 ? ` (${unread})` : ""}
							</TabsTrigger>
						</TabsList>
					</Tabs>
				</div>
				<InboxList
					unreadOnly={filter === "unread"}
					pinned={pinned}
					onNavigate={() => setOpen(false)}
				/>
			</PopoverContent>
		</Popover>
	);
};

const InviteText = ({ title, detail }: { title: string; detail: string }) => (
	<>
		<span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
			<Building2 className="size-4" aria-hidden />
		</span>
		<span className="flex min-w-0 flex-1 flex-col gap-0.5">
			<span className="text-sm font-medium break-words">{title}</span>
			<span className="text-xs break-words text-muted-foreground">
				{detail}
			</span>
		</span>
	</>
);
