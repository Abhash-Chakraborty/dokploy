import {
	apiKeysOffFor,
	bindingsOf,
	flagsFrom,
	isPrivileged,
	memberFor,
	overridesOf,
	type RbacCtx,
	resolvePermissions,
	rolesFor,
} from "./resolver";
import { ORG_ROLE, SCOPED_RESOURCES } from "./roles";
import { ancestry, applicableBindings, type ScopeRef } from "./scope";
import { assertScopeInOrg } from "./validate";

export type PermissionScope = {
	projectId?: string;
	environmentId?: string;
	serviceId?: string;
};

/** The most specific thing a scope names, or null for the organization. */
export const scopeRefOf = (scope: PermissionScope): ScopeRef | null => {
	if (scope.serviceId) return { type: "service", id: scope.serviceId };
	if (scope.environmentId) {
		return { type: "environment", id: scope.environmentId };
	}
	if (scope.projectId) return { type: "project", id: scope.projectId };
	return null;
};

type Flags = Record<string, Record<string, boolean>>;

export const withoutScopedRights = (flags: Flags): Flags =>
	Object.fromEntries(
		Object.entries(flags).map(([resource, actions]) => [
			resource,
			SCOPED_RESOURCES.has(resource)
				? Object.fromEntries(Object.keys(actions).map((a) => [a, false]))
				: actions,
		]),
	);

/**
 * The flags the UI reads, resolved for one project, environment or service
 * the way checkScoped decides: scoped resources come from the bindings that
 * apply there (the target's own and inherited ones, the member's and their
 * teams'), organization-level ones from the organization role. Owners and
 * admins get the organization-wide flags, as every scoped check lets them by.
 */
export const resolveScopedPermissions = async (
	ctx: RbacCtx,
	target: ScopeRef,
): Promise<Flags> => {
	const orgId = ctx.session.activeOrganizationId;
	const row = await memberFor(ctx);
	if (isPrivileged(row)) return resolvePermissions(ctx);

	const inOrg = await assertScopeInOrg(orgId, target.type, target.id).then(
		() => true,
		() => false,
	);
	const applicable = inOrg
		? applicableBindings(await bindingsOf(row, orgId), await ancestry(target))
		: [];
	const apiKeysOff = await apiKeysOffFor(row.id);
	const flags = flagsFrom({
		privileged: false,
		orgRoles: await rolesFor([ORG_ROLE], row, orgId),
		bindingRoles: await rolesFor(
			applicable.map((b) => b.role),
			row,
			orgId,
		),
		overrides: overridesOf(row, apiKeysOff),
	});
	if (apiKeysOff) flags.api = { read: false };
	// checkScoped refuses outright when no binding reaches the target, even
	// where a legacy switch would grant the action.
	return applicable.length === 0 ? withoutScopedRights(flags) : flags;
};
