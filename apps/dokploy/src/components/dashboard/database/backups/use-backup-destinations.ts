import { api } from "~/utils/api";

/**
 * Destinations a backup of `serviceId` may go to. For a service this is a
 * names-only list checked against the person's backup rights there, so it
 * works without organization-wide destination access; without a service (the
 * Dokploy server's own backups) it is the full list.
 */
export const useBackupDestinations = (
	serviceId: string | undefined,
	kind: "backup" | "volumeBackup",
) => {
	const forService = api.serviceScope.destinations.useQuery(
		{ serviceId: serviceId ?? "", kind },
		{ enabled: !!serviceId },
	);
	const all = api.destination.all.useQuery(undefined, {
		enabled: !serviceId,
	});
	return serviceId ? forService : all;
};
