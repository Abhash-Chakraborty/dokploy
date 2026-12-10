import { Bell, Loader2, Mail, PenBoxIcon, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import {
	DiscordIcon,
	GotifyIcon,
	LarkIcon,
	MattermostIcon,
	NtfyIcon,
	ResendIcon,
	SlackIcon,
	TeamsIcon,
	TelegramIcon,
} from "~/components/icons/notification-icons";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { HandleNotifications } from "./handle-notifications";

const NOTIFICATION_ICONS: Record<string, ReactNode> = {
	slack: <SlackIcon className="size-6" />,
	telegram: <TelegramIcon className="size-7" />,
	discord: <DiscordIcon className="size-7" />,
	email: <Mail className="size-6 text-muted-foreground" />,
	resend: <ResendIcon className="size-6 text-muted-foreground" />,
	gotify: <GotifyIcon className="size-6" />,
	ntfy: <NtfyIcon className="size-6" />,
	custom: <PenBoxIcon className="size-6 text-muted-foreground" />,
	lark: <LarkIcon className="size-7 text-muted-foreground" />,
	teams: <TeamsIcon className="size-7 text-muted-foreground" />,
	mattermost: <MattermostIcon className="size-7" />,
};

export const ShowNotifications = () => {
	const { data, isPending, refetch } = api.notification.all.useQuery();
	const { mutateAsync, isPending: isRemoving } =
		api.notification.remove.useMutation();
	const { data: permissions } = api.user.getPermissions.useQuery();

	return (
		<PageContainer>
			<PageHeader
				title="Notifications"
				description="Where Dokploy sends deploy, backup and server alerts: Slack, Discord, Telegram, Teams, email and more."
				actions={
					permissions?.notification.create ? <HandleNotifications /> : undefined
				}
			/>

			{isPending ? (
				<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Loading…
				</div>
			) : data?.length === 0 ? (
				<EmptyState
					icon={Bell}
					title="No notification channels yet"
					description="Add a channel to hear about deploys, failed builds, backups and server alerts."
					action={
						permissions?.notification.create ? (
							<HandleNotifications />
						) : undefined
					}
				/>
			) : (
				<div className="flex flex-col divide-y divide-border/70 border-y border-border/70">
					{data?.map((notification) => (
						<div
							key={notification.notificationId}
							className="flex min-h-14 items-center justify-between gap-4 py-2"
						>
							<div className="flex min-w-0 items-center gap-3">
								<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted [&_svg]:size-4">
									{NOTIFICATION_ICONS[notification.notificationType] ?? (
										<Bell className="size-4 text-muted-foreground" />
									)}
								</div>
								<div className="flex min-w-0 flex-col gap-0.5">
									<span className="truncate text-sm font-medium">
										{notification.name}
									</span>
									<span className="text-[13px] capitalize text-muted-foreground">
										{notification.notificationType}
									</span>
								</div>
							</div>
							<div className="flex shrink-0 items-center gap-1">
								<HandleNotifications
									notificationId={notification.notificationId}
								/>
								{permissions?.notification.delete && (
									<DialogAction
										title="Delete notification"
										description="Are you sure you want to delete this notification?"
										type="destructive"
										onClick={async () => {
											await mutateAsync({
												notificationId: notification.notificationId,
											})
												.then(() => {
													toast.success("Notification deleted");
													refetch();
												})
												.catch(() => {
													toast.error("Error deleting notification");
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
