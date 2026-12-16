import { api } from "~/utils/api";

/**
 * A container's `docker inspect`. Inside a compose page it goes through the
 * compose's own check, so people who can see that service don't need
 * organization-wide Docker access.
 */
export const useContainerConfig = ({
	containerId,
	serverId,
	composeId,
}: {
	containerId: string;
	serverId?: string;
	composeId?: string;
}) => {
	const viaCompose = api.serviceScope.containerConfig.useQuery(
		{ composeId: composeId ?? "", containerId },
		{ enabled: !!containerId && !!composeId },
	);
	const viaDocker = api.docker.getConfig.useQuery(
		{ containerId, serverId },
		{ enabled: !!containerId && !composeId },
	);
	return composeId ? viaCompose : viaDocker;
};
