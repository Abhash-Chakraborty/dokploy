import { createContext, type ReactNode, useContext } from "react";
import { api } from "~/utils/api";

export type PermissionScopeInput = {
	projectId?: string;
	environmentId?: string;
	serviceId?: string;
};

const ScopeContext = createContext<PermissionScopeInput | null>(null);

// Only the most specific id goes into the query key, so every component on a
// service page shares one cached answer.
const keyOf = (scope: PermissionScopeInput | null) => {
	if (scope?.serviceId) return { serviceId: scope.serviceId };
	if (scope?.environmentId) return { environmentId: scope.environmentId };
	if (scope?.projectId) return { projectId: scope.projectId };
	return null;
};

/**
 * Rights for one project, environment or service, resolved by the server the
 * way its own checks decide. Without a scope, the organization-wide flags.
 */
export const useScopedPermissions = (
	scope: PermissionScopeInput | null,
	{ enabled = true }: { enabled?: boolean } = {},
) => {
	const key = keyOf(scope);
	const org = api.user.getPermissions.useQuery(undefined, {
		enabled: enabled && !key,
	});
	const scoped = api.user.getScopedPermissions.useQuery(key ?? {}, {
		enabled: enabled && !!key,
	});
	return key ? scoped : org;
};

/** Makes usePermissions inside resolve for the thing the page shows. */
export const PermissionScope = ({
	scope,
	children,
}: {
	scope: PermissionScopeInput;
	children: ReactNode;
}) => <ScopeContext.Provider value={scope}>{children}</ScopeContext.Provider>;

/** The flags for the nearest PermissionScope, or the organization's. */
export const usePermissions = () =>
	useScopedPermissions(useContext(ScopeContext));
