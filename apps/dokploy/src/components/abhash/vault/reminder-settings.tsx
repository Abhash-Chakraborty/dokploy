import { Bell } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { Tile, type TileSpan } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { api } from "~/utils/api";

export const ReminderSettings = ({ span }: { span: TileSpan }) => {
	const utils = api.useUtils();
	const { data } = api.vault.reminderSettings.useQuery();
	const save = api.vault.setReminderSettings.useMutation();
	const [leadDays, setLeadDays] = useState("14");
	const [channels, setChannels] = useState<string[]>([]);

	useEffect(() => {
		if (!data) return;
		setLeadDays(String(data.settings.leadDays));
		setChannels(data.settings.notificationIds);
	}, [data]);

	if (!data) return null;
	const days = Number.parseInt(leadDays, 10);
	const valid = Number.isInteger(days) && days >= 1 && days <= 90;

	return (
		<Tile
			span={span}
			title="Reminders"
			description="A notification before a secret expires or its rotation is due, and again on the day."
			footer={
				<Button
					size="sm"
					disabled={!valid}
					isLoading={save.isPending}
					onClick={async () => {
						await save
							.mutateAsync({ leadDays: days, notificationIds: channels })
							.then(async () => {
								toast.success("Reminders saved");
								await utils.vault.invalidate();
							})
							.catch((error) => toast.error(error.message));
					}}
				>
					Save
				</Button>
			}
		>
			{!data.jobsEnabled && (
				<AlertBlock type="warning">
					Reminders are sent by background jobs, which are off. The owner can
					turn them on from Activity in the sidebar.
				</AlertBlock>
			)}
			<div className="flex flex-col gap-1.5">
				<Label htmlFor="vault-lead-days">Days of notice</Label>
				<Input
					id="vault-lead-days"
					inputMode="numeric"
					className="w-24"
					value={leadDays}
					onChange={(e) => setLeadDays(e.target.value.replace(/\D/g, ""))}
				/>
			</div>
			<div className="flex flex-col gap-2">
				<Label>Send to</Label>
				{data.channels.length === 0 ? (
					<p className="flex items-center gap-2 text-[13px] text-muted-foreground">
						<Bell className="size-4" aria-hidden />
						No notification channels yet. Add one under Settings →
						Notifications.
					</p>
				) : (
					<>
						<p className="text-xs text-muted-foreground">
							{channels.length === 0
								? "Every channel, until you pick some."
								: `${channels.length} of ${data.channels.length} channels.`}
						</p>
						<div className="flex flex-col gap-1.5">
							{data.channels.map((channel) => (
								<div
									key={channel.notificationId}
									className="flex items-center gap-2 text-sm"
								>
									<Checkbox
										id={`vault-channel-${channel.notificationId}`}
										checked={channels.includes(channel.notificationId)}
										onCheckedChange={(checked) =>
											setChannels((current) =>
												checked
													? [...current, channel.notificationId]
													: current.filter(
															(id) => id !== channel.notificationId,
														),
											)
										}
									/>
									<Label
										htmlFor={`vault-channel-${channel.notificationId}`}
										className="min-w-0 cursor-pointer truncate font-normal"
									>
										{channel.name}
									</Label>
									<span className="text-xs text-muted-foreground">
										{channel.notificationType}
									</span>
								</div>
							))}
						</div>
					</>
				)}
			</div>
		</Tile>
	);
};
