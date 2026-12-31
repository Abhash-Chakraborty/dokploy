import { toast } from "sonner";
import { SettingRow, Tile } from "~/components/shared/layout";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

/** Lets backups on Dokploy's own server sign in to S3 with that server's AWS role. */
export const HostRoleSwitch = () => {
	const utils = api.useUtils();
	const { data: me } = api.user.get.useQuery();
	const { data: destinations } = api.destination.all.useQuery();
	const { data: settings } = api.settings.getWebServerSettings.useQuery();
	const update = api.settings.updateS3EnvAuth.useMutation({
		onSuccess: () => utils.settings.getWebServerSettings.invalidate(),
		onError: (error) => toast.error(error.message),
	});
	const enabled =
		!!settings?.s3EnvAuthOrganizationId &&
		settings.s3EnvAuthOrganizationId === me?.organizationId;
	const keyless = destinations?.some((destination) => !destination.accessKey);
	if (me?.role !== "owner" || !settings || (!keyless && !enabled)) return null;
	return (
		<Tile span={12}>
			<SettingRow
				htmlFor="s3-host-role"
				label="Allow the Dokploy server's AWS role"
				description="Storage without keys works on your other servers already. Turn this on to use it for backups that run on the Dokploy server itself."
				control={
					<Switch
						id="s3-host-role"
						checked={enabled}
						disabled={update.isPending}
						onCheckedChange={(next) => update.mutate({ enabled: next })}
					/>
				}
			/>
		</Tile>
	);
};
