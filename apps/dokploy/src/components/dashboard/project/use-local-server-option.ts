import { api } from "~/utils/api";

/** Whether a new service may go on the Dokploy host itself. */
export const useLocalServerOption = () => {
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: webServerSettings } =
		api.settings.getWebServerSettings.useQuery();
	const { data: hostRuns } = api.serviceScope.hostRunsServices.useQuery();
	return (
		!isCloud && !webServerSettings?.remoteServersOnly && hostRuns !== false
	);
};
