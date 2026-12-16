import { Bell, Mail, PenBoxIcon, Trash2 } from "lucide-react";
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
import { Bento, EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { RecordGridSkeleton, RecordTile } from "../record-tile";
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
	const { data: projects } = api.project.all.useQuery();
	const scopeLabel = (projectIds: string[] | null) => {
		if (!projectIds?.length) return "All projects";
		return (
			projects
				?.filter((project) => projectIds.includes(project.projectId))
				.map((project) => project.name)
				.join(", ") || "Only some projects"
		);
	};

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
				<RecordGridSkeleton />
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
				<Bento>
					{data?.map((notification) => (
						<RecordTile
							key={notification.notificationId}
							media={
								<div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted [&_svg]:size-4">
									{NOTIFICATION_ICONS[notification.notificationType] ?? (
										<Bell className="size-4 text-muted-foreground" />
									)}
								</div>
							}
							title={notification.name}
							meta={
								<span className="truncate">
									<span className="capitalize">
										{notification.notificationType}
									</span>
									{" · "}
									{scopeLabel(notification.projectIds)}
								</span>
							}
							actions={
								<>
									{permissions?.notification.update && (
										<HandleNotifications
											notificationId={notification.notificationId}
										/>
									)}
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
								</>
							}
						/>
					))}
				</Bento>
			)}
		</PageContainer>
	);
};
