import { useId } from "react";
import { toast } from "sonner";
import { SettingRow } from "~/components/shared/layout";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

interface Props {
	serverId?: string;
}
export const ToggleDockerCleanup = ({ serverId }: Props) => {
	const switchId = useId();
	const { data, refetch } = api.settings.getWebServerSettings.useQuery(
		undefined,
		{
			enabled: !serverId,
		},
	);

	const { data: server, refetch: refetchServer } = api.server.one.useQuery(
		{
			serverId: serverId || "",
		},
		{
			enabled: !!serverId,
		},
	);

	const enabled = serverId
		? server?.enableDockerCleanup
		: data?.enableDockerCleanup;

	const { mutateAsync } = api.settings.updateDockerCleanup.useMutation();

	const handleToggle = async (checked: boolean) => {
		try {
			await mutateAsync({
				enableDockerCleanup: checked,
				...(serverId && { serverId }),
			} as {
				enableDockerCleanup: boolean;
				serverId?: string;
			});
			if (serverId) {
				await refetchServer();
			} else {
				await refetch();
			}
			toast.success("Docker cleanup updated");
		} catch {
			toast.error("Error updating Docker cleanup");
		}
	};

	return (
		<SettingRow
			htmlFor={switchId}
			label="Daily Docker cleanup"
			description={
				<>
					Prunes stopped containers, unused images, build cache and system
					resources once a day. Images of Compose services that only run on
					demand (backup runners, cron jobs) can be removed too; for a custom
					strategy use{" "}
					<a
						href="https://docs.dokploy.com/docs/core/schedule-jobs#example-1-automatic-docker-cleanup"
						target="_blank"
						rel="noopener noreferrer"
						className="text-foreground underline underline-offset-4"
					>
						schedule jobs
					</a>
					.
				</>
			}
			control={
				<Switch
					id={switchId}
					checked={!!enabled}
					onCheckedChange={handleToggle}
				/>
			}
		/>
	);
};
