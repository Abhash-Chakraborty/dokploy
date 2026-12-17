import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashMemberExternal,
	abhashMemberMeta,
	abhashRoleBinding,
	member,
} from "../../../db/schema";
import type { BindingScope } from "../../../db/schema/abhash-rbac";
import {
	enterpriseOnlyResources,
	statements,
} from "../../../lib/access-control";
import {
	clampExternalBindings,
	clampExternalRole,
	hasEnded,
} from "../access-rules/clamp";
import {
	CREATOR_ROLE,
	loadRole,
	ORG_ROLE,
	roleGrants,
	SCOPED_RESOURCES,
} from "./roles";
import {
	ancestry,
	applicableBindings,
	type Binding,
	bindingsFor,
	type ScopeRef,
	type Visibility,
	visibilityOf,
} from "./scope";

type Permissions = Record<string, readonly string[]>;
type Role = NonNullable<Awaited<ReturnType<typeof loadRole>>>;

export type RbacCtx = {
	user: { id: string };
	session: { activeOrganizationId: string };
	/** Set by withPermission: what the route itself requires. */
	abhashRequired?: Permissions;
	/**
	 * Set by the tRPC middleware. A scoped check that passes for someone who
	 * may not read environment variables at that target flips it, and the
	 * response then has variable values and credentials masked.
	 */
	abhashRedact?: { secrets: boolean; revealed?: boolean };
};

type MemberFields = typeof member.$inferSelect;

type MemberRow = Awaited<ReturnType<typeof requireMember>>;

const loadMemberRow = (userId: string, organizationId: string) =>
	db.query.member.findFirst({
		where: and(
			eq(member.userId, userId),
			eq(member.organizationId, organizationId),
		),
		with: { user: true },
	});

const denied = (message = "Permission denied") =>
	new TRPCError({ code: "UNAUTHORIZED", message });

type External = typeof abhashMemberExternal.$inferSelect;

/**
 * An external member acts as a plain member limited to what was granted on
 * projects and environments, and has no access once their end date passes.
 */
export const asExternal = <T extends { role: string }>(
	row: T,
	external: Pick<External, "expiresAt" | "endedAt"> | null | undefined,
	now = new Date(),
): T & { external: boolean } => {
	if (!external) return { ...row, external: false };
	if (hasEnded(external, now)) {
		throw denied("Your access to this organization has ended");
	}
	return { ...row, role: clampExternalRole(row.role), external: true };
};

const requireMember = async (userId: string, organizationId: string) => {
	const row = await loadMemberRow(userId, organizationId);
	if (!row || row.user.banned) throw denied();
	const external = await db.query.abhashMemberExternal.findFirst({
		where: eq(abhashMemberExternal.memberId, row.id),
		columns: { expiresAt: true, endedAt: true },
	});
	return asExternal(row, external);
};

// Read only where API access is in question, not on every check.
export const apiKeysOffFor = async (memberId: string) =>
	!!(
		await db.query.abhashMemberMeta.findFirst({
			where: eq(abhashMemberMeta.memberId, memberId),
			columns: { apiKeysOff: true },
		})
	)?.apiKeysOff;

export const bindingsOf = async (
	row: { userId: string; external: boolean },
	organizationId: string,
) => {
	const bindings = await bindingsFor(row.userId, organizationId);
	return row.external ? clampExternalBindings(bindings) : bindings;
};

// A page's tRPC batch runs a dozen permission checks for the same person.
// Each request builds its own session object, so keying on it caches the
// member row for one request only: role changes still apply immediately.
const memberCache = new WeakMap<object, Promise<MemberRow>>();
export const memberFor = (ctx: RbacCtx) => {
	const key = ctx.session as object;
	const hit = memberCache.get(key);
	if (hit) return hit;
	const pending = requireMember(ctx.user.id, ctx.session.activeOrganizationId);
	memberCache.set(key, pending);
	pending.catch(() => memberCache.delete(key));
	return pending;
};

export const isPrivileged = (row: Pick<MemberFields, "role">): boolean =>
	row.role === "owner" || row.role === "admin";

// The per-member switches that predate roles. Honoured for the built-in
// "member" role only, exactly as the legacy checks do.
export const legacyOverrides = (
	row: MemberFields,
): Record<string, Set<string>> => {
	if (row.role !== "member") return {};
	const on = (flag: boolean | null, ...actions: string[]) =>
		flag ? actions : [];
	return Object.fromEntries(
		Object.entries({
			project: [
				...on(row.canCreateProjects, "create"),
				...on(row.canDeleteProjects, "delete"),
			],
			service: [
				...on(row.canCreateServices, "create"),
				...on(row.canDeleteServices, "delete"),
			],
			environment: [
				...on(row.canCreateEnvironments, "create"),
				...on(row.canDeleteEnvironments, "delete"),
			],
			traefikFiles: on(row.canAccessToTraefikFiles, "read"),
			docker: on(row.canAccessToDocker, "read"),
			api: on(row.canAccessToAPI, "read"),
			sshKeys: on(row.canAccessToSSHKeys, "read", "create", "delete"),
			gitProviders: on(row.canAccessToGitProviders, "read", "create", "delete"),
		}).map(([resource, actions]) => [resource, new Set(actions)]),
	);
};

/**
 * Under role bindings every member may hold personal API keys, which act with
 * the member's own access, unless an admin switched them off. The legacy
 * "Access to API/CLI" switch defaults to off, so it stays with the legacy
 * engine only.
 */
export const overridesOf = (
	row: MemberFields,
	apiKeysOff: boolean,
): Record<string, Set<string>> => ({
	...legacyOverrides(row),
	api: new Set(apiKeysOff ? [] : ["read"]),
});

export const rolesFor = async (
	names: string[],
	row: Pick<MemberFields, "role">,
	organizationId: string,
): Promise<Role[]> => {
	// ORG_ROLE stands for the member's organization role, resolved as one.
	const roles = await Promise.all(
		[...new Set(names)].map((n) =>
			n === ORG_ROLE
				? loadRole(row.role, organizationId, { orgRole: true })
				: loadRole(n, organizationId),
		),
	);
	return roles.filter((r): r is Role => r !== null);
};

export const grantedBy = (
	roles: Role[],
	overrides: Record<string, Set<string>>,
	resource: string,
	action: string,
): boolean =>
	overrides[resource]?.has(action) ||
	roles.some((role) => roleGrants(role, resource, action));

const firstGap = (
	permissions: Permissions,
	granted: (resource: string, action: string) => boolean,
) => {
	for (const [resource, actions] of Object.entries(permissions)) {
		for (const action of actions) {
			if (!granted(resource, action)) return `${resource}:${action}`;
		}
	}
	return null;
};

// Matches the legacy engine: the roles must cover every requested action, or
// the legacy switches must; the two are never combined within one check.
const missing = (
	permissions: Permissions,
	roles: Role[],
	overrides: Record<string, Set<string>>,
) => {
	const roleGap = firstGap(permissions, (resource, action) =>
		roles.some((role) => roleGrants(role, resource, action)),
	);
	if (!roleGap) return null;
	const overrideGap = firstGap(
		permissions,
		(resource, action) => !!overrides[resource]?.has(action),
	);
	return overrideGap ? roleGap : null;
};

/** Owners and admins are checked exactly as the legacy engine does. */
const checkPrivileged = async (
	row: MemberRow,
	organizationId: string,
	permissions: Permissions,
) => {
	const allEnterprise = Object.keys(permissions).every((r) =>
		enterpriseOnlyResources.has(r),
	);
	if (allEnterprise) return;
	const [role] = await rolesFor([ORG_ROLE], row, organizationId);
	if (!role || missing(permissions, [role], {})) throw denied();
};

const merge = (a: Permissions, b: Permissions | undefined): Permissions => {
	if (!b) return a;
	const out: Record<string, Set<string>> = {};
	for (const source of [a, b]) {
		for (const [resource, actions] of Object.entries(source)) {
			out[resource] ??= new Set();
			for (const action of actions) out[resource].add(action);
		}
	}
	return Object.fromEntries(Object.entries(out).map(([r, s]) => [r, [...s]]));
};

const scopedOnly = (permissions: Permissions | undefined): Permissions =>
	Object.fromEntries(
		Object.entries(permissions ?? {}).filter(([r]) => SCOPED_RESOURCES.has(r)),
	);

/**
 * Unscoped check ("may this member do X at all?"). Organization-level
 * resources come from the organization role; scoped resources also from any
 * binding, since the route will then check the specific target.
 */
export const checkPermission = async (
	ctx: RbacCtx,
	permissions: Permissions,
) => {
	const orgId = ctx.session.activeOrganizationId;
	const row = await memberFor(ctx);
	if (isPrivileged(row)) return checkPrivileged(row, orgId, permissions);
	const apiKeysOff = !!permissions.api && (await apiKeysOffFor(row.id));
	// Also beats a custom role that grants api:read.
	if (apiKeysOff) throw denied("An admin switched off API keys for you");

	const bindings = await bindingsOf(row, orgId);
	const orgRoles = await rolesFor([ORG_ROLE], row, orgId);
	const allRoles = await rolesFor(
		[ORG_ROLE, ...bindings.map((b) => b.role)],
		row,
		orgId,
	);
	const overrides = overridesOf(row, apiKeysOff);
	const scoped = Object.fromEntries(
		Object.entries(permissions).filter(([r]) => SCOPED_RESOURCES.has(r)),
	);
	const orgLevel = Object.fromEntries(
		Object.entries(permissions).filter(([r]) => !SCOPED_RESOURCES.has(r)),
	);
	const roles = Object.keys(scoped).length ? allRoles : orgRoles;
	const gap =
		Object.keys(orgLevel).length && Object.keys(scoped).length
			? (missing(orgLevel, orgRoles, overrides) ??
				missing(scoped, allRoles, overrides))
			: missing(permissions, roles, overrides);
	if (gap) throw denied(`Missing permission ${gap}`);
};

/** Scoped check: the member needs `permissions` at `target` specifically. */
export const checkScoped = async (
	ctx: RbacCtx,
	target: ScopeRef,
	permissions: Permissions,
	message = "You don't have access to this resource",
) => {
	const orgId = ctx.session.activeOrganizationId;
	const row = await memberFor(ctx);
	const needed = merge(permissions, scopedOnly(ctx.abhashRequired));
	if (isPrivileged(row)) return checkPrivileged(row, orgId, needed);

	const chain = await ancestry(target);
	const applicable = applicableBindings(await bindingsOf(row, orgId), chain);
	if (applicable.length === 0) throw denied(message);
	const roles = await rolesFor(
		applicable.map((b) => b.role),
		row,
		orgId,
	);
	const overrides = legacyOverrides(row);
	const gap = missing(needed, roles, overrides);
	if (gap) throw denied(`${message} (${gap})`);
	if (ctx.abhashRedact && missing(secretReads(target), roles, overrides)) {
		ctx.abhashRedact.secrets = true;
	}
};

// What a response about `target` may contain: a project or environment page
// carries its own shared variables and its services' variables.
const secretReads = (target: ScopeRef): Permissions => {
	if (target.type === "project") {
		return {
			projectEnvVars: ["reveal"],
			environmentEnvVars: ["reveal"],
			envVars: ["reveal"],
		};
	}
	if (target.type === "environment") {
		return { environmentEnvVars: ["reveal"], envVars: ["reveal"] };
	}
	return { envVars: ["reveal"] };
};

/** Whether variable values and credentials at `target` are hidden from this member. */
export const secretsHiddenAt = async (
	ctx: RbacCtx,
	target: ScopeRef,
): Promise<boolean> => {
	const orgId = ctx.session.activeOrganizationId;
	const row = await memberFor(ctx);
	if (isPrivileged(row)) return false;
	const applicable = applicableBindings(
		await bindingsOf(row, orgId),
		await ancestry(target),
	);
	const roles = await rolesFor(
		applicable.map((b) => b.role),
		row,
		orgId,
	);
	return !!missing(secretReads(target), roles, legacyOverrides(row));
};

/** Flags for the scope of a check that already passed elsewhere (list endpoints). */
export const noteSecretAccess = async (
	ctx: RbacCtx,
	target: ScopeRef,
): Promise<void> => {
	if (!ctx.abhashRedact || ctx.abhashRedact.secrets) return;
	if (await secretsHiddenAt(ctx, target)) ctx.abhashRedact.secrets = true;
};

/**
 * The permission flags the UI reads, as "may this member do X anywhere".
 * Organization-level resources come from the organization role. Scoped ones
 * come only from role bindings (an "@org" binding stands for the organization
 * role), because a scoped check never consults the organization role
 * directly: a member with no binding that grants an action cannot do it
 * anywhere, so the flag must say so. The exception is creating a project:
 * there is no scope to bind it to, so the server checks it against the
 * organization role as well (checkProjectAccess), and the flag follows.
 */
export const flagsFrom = (input: {
	privileged: boolean;
	orgRoles: Role[];
	bindingRoles: Role[];
	overrides: Record<string, Set<string>>;
}): Record<string, Record<string, boolean>> => {
	const result: Record<string, Record<string, boolean>> = {};
	for (const [resource, actions] of Object.entries(statements)) {
		result[resource] = {};
		const scoped = SCOPED_RESOURCES.has(resource) && !input.privileged;
		for (const action of actions) {
			result[resource][action] =
				(input.privileged && enterpriseOnlyResources.has(resource)) ||
				grantedBy(
					!scoped
						? input.orgRoles
						: resource === "project" && action === "create"
							? [...input.orgRoles, ...input.bindingRoles]
							: input.bindingRoles,
					input.overrides,
					resource,
					action,
				);
		}
	}
	return result;
};

export const resolvePermissions = async (ctx: RbacCtx) => {
	const orgId = ctx.session.activeOrganizationId;
	const row = await memberFor(ctx);
	const privileged = isPrivileged(row);
	const bindings = privileged ? [] : await bindingsOf(row, orgId);
	const apiKeysOff = !privileged && (await apiKeysOffFor(row.id));
	const flags = flagsFrom({
		privileged,
		orgRoles: await rolesFor([ORG_ROLE], row, orgId),
		bindingRoles: await rolesFor(
			bindings.map((b) => b.role),
			row,
			orgId,
		),
		overrides: overridesOf(row, apiKeysOff),
	});
	// Also beats a custom role that grants api:read.
	if (apiKeysOff) flags.api = { read: false };
	return flags;
};

/** Whether this member may hold and use personal API keys right now. */
export const apiKeysAllowed = async (ctx: RbacCtx): Promise<boolean> => {
	const row = await memberFor(ctx);
	return isPrivileged(row) || !(await apiKeysOffFor(row.id));
};

/**
 * The member row as the legacy engine returns it, with the access lists
 * computed from role bindings. Most listing code filters on these lists.
 */
export const findMemberWithAccess = async (
	userId: string,
	organizationId: string,
) => {
	const row = await requireMember(userId, organizationId);
	if (isPrivileged(row)) return row;
	const access = await accessOf(row, organizationId);
	return {
		...row,
		accessedProjects: access.projects,
		accessedEnvironments: access.environments,
		accessedServices: access.services,
		accessedServers: access.servers,
		accessedGitProviders: access.gitProviders,
	};
};

const accessOf = async (
	row: MemberRow,
	organizationId: string,
): Promise<Visibility> => {
	const bindings = await bindingsOf(row, organizationId);
	const orgWide = bindings.filter(
		(b) => b.scopeType === "organization" && b.inherit,
	);
	const orgWideRoles = await rolesFor(
		orgWide.map((b) => b.role),
		row,
		organizationId,
	);
	return visibilityOf(bindings, organizationId, {
		seesAllServers: orgWideRoles.some((r) => roleGrants(r, "server", "read")),
		seesAllGitProviders: orgWideRoles.some((r) =>
			roleGrants(r, "gitProviders", "read"),
		),
	});
};

export const accessibleIds = async (
	userId: string,
	organizationId: string,
	kind: "servers" | "gitProviders",
) => {
	const row = await requireMember(userId, organizationId);
	if (isPrivileged(row)) {
		const all = await visibilityOf([], organizationId, {
			seesAllServers: kind === "servers",
			seesAllGitProviders: kind === "gitProviders",
			includeReserved: true,
		});
		return new Set(all[kind]);
	}
	return new Set((await accessOf(row, organizationId))[kind]);
};

/**
 * Servers granted to this member by a server binding, directly or through a
 * team. Organization-wide grants are left out: they never show a server
 * read-only on their own.
 */
export const serverGrantIds = async (
	userId: string,
	organizationId: string,
): Promise<Set<string>> => {
	const row = await requireMember(userId, organizationId);
	if (isPrivileged(row)) return new Set();
	const bindings = await bindingsOf(row, organizationId);
	return new Set(
		bindings.filter((b) => b.scopeType === "server").map((b) => b.scopeId),
	);
};

/**
 * Lets a member reach what they created. A new project is theirs to run, so
 * they become its project admin. Inside an existing project they keep the
 * access that let them create the environment or service: nothing new when
 * an inherited grant already reaches it, otherwise the roles they hold on its
 * parents. Never a fresh "@org" grant: that follows the organization role, so
 * a later role change would silently widen it. Owners and admins reach
 * everything already.
 */
export const grantCreator = async (
	ctx: RbacCtx,
	scopeType: BindingScope,
	scopeId: string,
) => {
	const orgId = ctx.session.activeOrganizationId;
	const row = await memberFor(ctx);
	if (isPrivileged(row)) return;
	const grant = (role: string, inherit: boolean) => ({
		organizationId: orgId,
		subjectType: "user" as const,
		subjectId: ctx.user.id,
		role,
		scopeType,
		scopeId,
		inherit,
		source: role === ORG_ROLE ? ("legacy" as const) : ("manual" as const),
		createdBy: ctx.user.id,
	});
	if (scopeType === "project") {
		await db
			.insert(abhashRoleBinding)
			.values(grant(CREATOR_ROLE, true))
			.onConflictDoNothing();
		return;
	}
	const chain = await ancestry({ type: scopeType, id: scopeId });
	const bindings = await bindingsOf(row, orgId);
	if (applicableBindings(bindings, chain).length > 0) return;
	const parents = chain.slice(1).filter((ref) => ref.type !== "organization");
	const roles = new Set(
		bindings
			.filter((b) =>
				parents.some((p) => p.type === b.scopeType && p.id === b.scopeId),
			)
			.map((b) => b.role),
	);
	if (roles.size === 0) return;
	await db
		.insert(abhashRoleBinding)
		.values([...roles].map((role) => grant(role, false)))
		.onConflictDoNothing();
};

export type { Binding, Role };
