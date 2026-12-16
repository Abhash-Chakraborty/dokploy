import { api } from "~/utils/api";

/**
 * Registry names for a service's pickers, checked against the right to change
 * that service rather than organization-wide registry access.
 */
export const useServiceRegistries = (serviceId: string) =>
	api.serviceScope.registries.useQuery({ serviceId }, { enabled: !!serviceId });
