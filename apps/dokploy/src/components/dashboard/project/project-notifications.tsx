import { Link } from "@tanstack/react-router";
import { Bell } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import { Skeleton } from "~/components/ui/skeleton";
import { api } from "~/utils/api";

const EVENTS = [
	["appDeploy", "deploys"],
	["appBuildError", "build errors"],
	["databaseBackup", "database backups"],
	["volumeBackup", "volume backups"],
	["containerHealth", "crash loops"],
	["scheduleFailure", "failed schedules"],
	["ciFailure", "failed CI jobs"],
	["ciFailingRepeatedly", "CI failing repeatedly"],
] as const;

export const ProjectNotifications = ({ projectId }: { projectId: string }) => {
	const [open, setOpen] = useState(false);
	const { data, isPending } = api.notification.forProject.useQuery(
		{ projectId },
		{ enabled: open },
	);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button variant="outline">
					<Bell className="size-4 text-muted-foreground" />
					Notifications
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-80 p-0">
				<div className="border-b px-3 py-2 text-sm font-medium">
					Channels that cover this project
				</div>
				<div className="flex max-h-72 flex-col overflow-y-auto py-1">
					{isPending ? (
						<div className="flex flex-col gap-2 px-3 py-2">
							<Skeleton className="h-4 w-3/4" />
							<Skeleton className="h-3 w-1/2" />
						</div>
					) : data?.length === 0 ? (
						<p className="px-3 py-2 text-sm text-muted-foreground">
							No channel sends alerts for this project.
						</p>
					) : (
						data?.map((channel) => {
							const events = EVENTS.filter(([key]) => channel[key]).map(
								([, label]) => label,
							);
							return (
								<div key={channel.notificationId} className="px-3 py-2">
									<div className="flex items-center justify-between gap-2 text-sm">
										<span className="truncate">{channel.name}</span>
										<span className="shrink-0 text-xs capitalize text-muted-foreground">
											{channel.notificationType}
										</span>
									</div>
									<p className="text-xs text-muted-foreground">
										{events.length ? events.join(", ") : "No project events"}
										{channel.projectIds?.length ? "" : " · all projects"}
									</p>
								</div>
							);
						})
					)}
				</div>
				<div className="border-t px-3 py-2">
					<Link
						to="/dashboard/settings/notifications"
						className="text-sm text-primary hover:underline"
						onClick={() => setOpen(false)}
					>
						Manage notifications
					</Link>
				</div>
			</PopoverContent>
		</Popover>
	);
};
