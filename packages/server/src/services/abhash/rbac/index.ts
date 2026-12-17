import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashMemberMeta,
	abhashRoleBinding,
	member,
} from "../../../db/schema";
import type { BindingScope } from "../../../db/schema/abhash-rbac";
import { maskEnvText } from "../agents/redact";
import { isFlagEnabled, setSetting } from "../flags";
import {
	accessibleIds,
	apiKeysAllowed,
	checkPermission,
	checkScoped,
	findMemberWithAccess,
	grantCreator,
	noteSecretAccess,
	type RbacCtx,
	resolvePermissions,
	secretsHiddenAt,
	serverGrantIds,
} from "./resolver";
import { ORG_ROLE } from "./roles";
import type { ScopeRef } from "./scope";
import { resolveScopedPermissions } from "./scoped";

export const rbacV2Enabled = () => isFlagEnabled("rbac.v2");

/**
 * The permission flags the UI reads follow role bindings only once the owner
 * has seen what that changes (Settings > Members & access). Turning the
 * engine on applies it at the same time.
 */
export const rbacV2FlagsEnabled = async (): Promise<boolean> =>
	(await rbacV2Enabled()) && (await isFlagEnabled("rbac.v2.flags"));

type Permissions = Record<string, readonly string[]>;

/**
 * Role-binding implementations of services/permission.ts. Each function has
 * the signature of its legacy counterpart; permission.ts delegates here when
 * the rbac.v2 flag is on.
 */
export const rbacV2 = {
	checkPermission: (ctx: RbacCtx, permissions: Permissions) =>
		checkPermission(ctx, permissions),

	resolvePermissions,

	resolveScopedPermissions,

	apiKeysAllowed,

	findMemberByUserId: findMemberWithAccess,

	checkProjectAccess: (
		ctx: RbacCtx,
		action: "create" | "delete",
		projectId?: string,
	) =>
		action === "create" || !projectId
			? checkPermission(ctx, { project: [action] })
			: checkScoped(
					ctx,
					{ type: "project", id: projectId },
					{ project: [action] },
					"You don't have access to this project",
				),

	checkServicePermissionAndAccess: (
		ctx: RbacCtx,
		serviceId: string,
		permissions: Permissions,
	) =>
		checkScoped(
			ctx,
			{ type: "service", id: serviceId },
			permissions,
			"You don't have access to this service",
		),

	// Legacy quirk kept: for "create" the id is the target project.
	checkServiceAccess: (
		ctx: RbacCtx,
		serviceId: string,
		action: "create" | "read" | "delete" = "read",
	) =>
		action === "create"
			? checkScoped(
					ctx,
					{ type: "project", id: serviceId },
					{ service: ["create"] },
					"You don't have access to this project",
				)
			: checkScoped(
					ctx,
					{ type: "service", id: serviceId },
					{ service: [action] },
					"You don't have access to this service",
				),

	checkEnvironmentAccess: (
		ctx: RbacCtx,
		environmentId: string,
		action: "read" | "create" | "delete" = "read",
	) =>
		action === "create"
			? checkPermission(ctx, { environment: ["create"] })
			: checkScoped(
					ctx,
					{ type: "environment", id: environmentId },
					{ environment: [action] },
					"You don't have access to this environment",
				),

	checkEnvironmentCreationPermission: (ctx: RbacCtx, projectId: string) =>
		checkScoped(
			ctx,
			{ type: "project", id: projectId },
			{ environment: ["create"] },
			"You don't have access to this project",
		),

	checkEnvironmentDeletionPermission: (ctx: RbacCtx, projectId: string) =>
		checkScoped(
			ctx,
			{ type: "project", id: projectId },
			{ environment: ["delete"] },
			"You don't have access to this project",
		),

	grantCreator: (ctx: RbacCtx, scopeType: BindingScope, id: string) =>
		grantCreator(ctx, scopeType, id),

	accessibleIds,

	serverGrantIds,

	noteSecretAccess,

	secretsHiddenAt,
};

/**
 * Runs on every API key request, so switching a member's keys off stops them
 * at once instead of only hiding the button. The legacy engine only checked
 * at creation, and keeps doing so.
 */
export const apiKeyAllowedFor = async (row: {
	id: string;
	role: string;
}): Promise<boolean> => {
	if (row.role === "owner" || row.role === "admin") return true;
	if (!(await rbacV2Enabled())) return true;
	const meta = await db.query.abhashMemberMeta.findFirst({
		where: eq(abhashMemberMeta.memberId, row.id),
		columns: { apiKeysOff: true },
	});
	return !meta?.apiKeysOff;
};

/**
 * Marks the response for masking when the caller may not read variable
 * values at `target`. Used by list and page endpoints that check access
 * through the member's lists rather than a scoped check. The legacy engine
 * never hid them, so this does nothing while it is in charge.
 */
export const noteSecretAccessAt = async (
	ctx: RbacCtx,
	target: ScopeRef,
): Promise<void> => {
	if (await rbacV2Enabled()) await noteSecretAccess(ctx, target);
};

/**
 * Whether variable values at `target` are hidden from the caller. Always
 * false under the legacy engine, which never hid them.
 */
export const secretsHiddenFor = async (
	ctx: RbacCtx,
	target: ScopeRef,
): Promise<boolean> =>
	(await rbacV2Enabled()) && (await secretsHiddenAt(ctx, target));

/** Masks `env` on rows whose scope the caller may not read variables in. */
export const maskHiddenEnv = async <T extends { env?: string | null }>(
	ctx: RbacCtx,
	rows: T[],
	targetOf: (row: T) => ScopeRef,
): Promise<T[]> => {
	if (!(await rbacV2Enabled())) return rows;
	return Promise.all(
		rows.map(async (row) =>
			row.env && (await secretsHiddenAt(ctx, targetOf(row)))
				? { ...row, env: maskEnvText(row.env) }
				: row,
		),
	);
};

/**
 * A project's or environment's own settings (name, description, shared
 * variables) need write access to its shared variables there. The legacy
 * engine checked this organization-wide; the router keeps doing that.
 */
export const checkSettingsAccess = async (
	ctx: RbacCtx,
	target: { type: "project" | "environment"; id: string },
): Promise<void> => {
	if (!(await rbacV2Enabled())) return;
	await checkScoped(
		ctx,
		target,
		target.type === "project"
			? { projectEnvVars: ["write"] }
			: { environmentEnvVars: ["write"] },
		`You can't change this ${target.type}'s settings`,
	);
};

const LEGACY_SCOPES: [keyof typeof member.$inferSelect, BindingScope][] = [
	["accessedProjects", "project"],
	["accessedEnvironments", "environment"],
	["accessedServices", "service"],
	["accessedServers", "server"],
	["accessedGitProviders", "gitProvider"],
];

/**
 * Mirrors a member's legacy access lists into "@org" bindings without
 * inheritance, which reproduces the legacy decisions exactly. Run when the
 * flag is turned on and whenever the legacy lists change.
 */
export const syncLegacyBindings = async (memberId: string) => {
	const row = await db.query.member.findFirst({
		where: eq(member.id, memberId),
	});
	if (!row) return;
	const wanted = LEGACY_SCOPES.flatMap(([column, scopeType]) =>
		((row[column] as string[] | null) ?? []).map((scopeId) => ({
			scopeType,
			scopeId,
		})),
	);
	await db.transaction(async (tx) => {
		const keep = wanted.map((w) => `${w.scopeType}:${w.scopeId}`);
		const existing = await tx.query.abhashRoleBinding.findMany({
			where: and(
				eq(abhashRoleBinding.organizationId, row.organizationId),
				eq(abhashRoleBinding.subjectType, "user"),
				eq(abhashRoleBinding.subjectId, row.userId),
				eq(abhashRoleBinding.source, "legacy"),
			),
			columns: { id: true, scopeType: true, scopeId: true },
		});
		const stale = existing
			.filter((b) => !keep.includes(`${b.scopeType}:${b.scopeId}`))
			.map((b) => b.id);
		if (stale.length) {
			await tx
				.delete(abhashRoleBinding)
				.where(inArray(abhashRoleBinding.id, stale));
		}
		if (wanted.length) {
			await tx
				.insert(abhashRoleBinding)
				.values(
					wanted.map((w) => ({
						organizationId: row.organizationId,
						subjectType: "user" as const,
						subjectId: row.userId,
						role: ORG_ROLE,
						scopeType: w.scopeType,
						scopeId: w.scopeId,
						inherit: false,
						source: "legacy" as const,
					})),
				)
				.onConflictDoNothing();
		}
	});
};

/**
 * Grants what the legacy lists used to record (creator or reassignment
 * access) as "@org" bindings, the form those lists take under role bindings.
 */
export const grantMirrored = async (
	organizationId: string,
	userId: string,
	scopes: { scopeType: BindingScope; scopeId: string }[],
) => {
	if (!scopes.length) return;
	await db
		.insert(abhashRoleBinding)
		.values(
			scopes.map((s) => ({
				organizationId,
				subjectType: "user" as const,
				subjectId: userId,
				role: ORG_ROLE,
				scopeType: s.scopeType,
				scopeId: s.scopeId,
				inherit: false,
				source: "legacy" as const,
			})),
		)
		.onConflictDoNothing();
};

/**
 * Rewrites each non-admin member's legacy lists from their "@org" bindings,
 * the part of their access the legacy engine can express. Nothing writes the
 * lists while role bindings are on, so they go stale; running this when the
 * engine is turned off means the next turn-on mirrors only current access
 * back, never a grant that was removed or never made. Migration 0262 does the
 * same once for installs that already run the engine.
 */
export const rebuildLegacyLists = async () => {
	const [rows, mirrored] = await Promise.all([
		db.query.member.findMany(),
		db.query.abhashRoleBinding.findMany({
			where: and(
				eq(abhashRoleBinding.subjectType, "user"),
				eq(abhashRoleBinding.source, "legacy"),
				eq(abhashRoleBinding.role, ORG_ROLE),
			),
			columns: {
				organizationId: true,
				subjectId: true,
				scopeType: true,
				scopeId: true,
			},
		}),
	]);
	let changed = 0;
	for (const row of rows) {
		if (row.role === "owner" || row.role === "admin") continue;
		const mine = mirrored.filter(
			(b) =>
				b.organizationId === row.organizationId && b.subjectId === row.userId,
		);
		const listOf = (scopeType: BindingScope) =>
			[
				...new Set(
					mine.filter((b) => b.scopeType === scopeType).map((b) => b.scopeId),
				),
			].sort();
		const lists = {
			accessedProjects: listOf("project"),
			accessedEnvironments: listOf("environment"),
			accessedServices: listOf("service"),
			accessedServers: listOf("server"),
			accessedGitProviders: listOf("gitProvider"),
		};
		const same = (Object.keys(lists) as (keyof typeof lists)[]).every(
			(column) =>
				JSON.stringify([...new Set(row[column])].sort()) ===
				JSON.stringify(lists[column]),
		);
		if (same) continue;
		await db.update(member).set(lists).where(eq(member.id, row.id));
		changed++;
	}
	return changed;
};

export const syncAllLegacyBindings = async () => {
	const members = await db.query.member.findMany({ columns: { id: true } });
	for (const m of members) await syncLegacyBindings(m.id);
	return members.length;
};

/**
 * Turns role bindings on or off and returns how many members were mirrored.
 * Turning on mirrors the legacy lists so nobody gains or loses access at that
 * moment, but only from off: the lists are not kept while the engine is on,
 * and mirroring them again would make stale entries into grants. Turning off
 * rebuilds the lists from current access for the legacy engine.
 */
export const switchRbacV2 = async (enabled: boolean, by?: string) => {
	const on = await rbacV2Enabled();
	let mirrored = 0;
	if (enabled && !on) mirrored = await syncAllLegacyBindings();
	if (!enabled && on) await rebuildLegacyLists();
	// The preview the owner saw before turning it on covered the flags too.
	if (enabled) await setSetting("rbac.v2.flags", true, by);
	await setSetting("rbac.v2", enabled, by);
	return mirrored;
};

export { explainAccess } from "./explain";
export {
	type AccessPreview,
	type MemberChange,
	memberChanges,
	type PreviewMode,
	previewAccessChange,
	type ScopeChange,
} from "./preview";
export { BINDING_ROLES, ORG_ROLE } from "./roles";
export { ancestry } from "./scope";
export {
	type PermissionScope,
	scopeRefOf,
	withoutScopedRights,
} from "./scoped";
export type { RbacCtx, ScopeRef };

type Writer = Pick<typeof db, "query" | "insert" | "update" | "delete">;

/**
 * Pins a member's "@org" grants to the role they hold now. Call it before
 * changing that role: "@org" means "whatever my organization role is", so a
 * new role would otherwise change what they can do on every project,
 * environment and service those grants cover, usually widening it. The
 * organization role then decides only organization-wide rights. Grants of
 * owners and admins are left alone: they never applied to them.
 */
export const pinOrgBindings = async (
	organizationId: string,
	userId: string,
	currentRole: string,
	tx: Writer = db,
): Promise<number> => {
	if (currentRole === "owner" || currentRole === "admin") return 0;
	if (!(await rbacV2Enabled())) return 0;
	const where = and(
		eq(abhashRoleBinding.organizationId, organizationId),
		eq(abhashRoleBinding.subjectType, "user"),
		eq(abhashRoleBinding.subjectId, userId),
		eq(abhashRoleBinding.role, ORG_ROLE),
	);
	const rows = await tx.query.abhashRoleBinding.findMany({ where });
	if (rows.length === 0) return 0;
	await tx
		.insert(abhashRoleBinding)
		.values(
			rows.map(({ id: _id, createdAt: _at, ...row }) => ({
				...row,
				role: currentRole,
				source: "manual" as const,
			})),
		)
		.onConflictDoNothing();
	await tx.delete(abhashRoleBinding).where(where);
	return rows.length;
};

/** Keeps grants of a renamed custom role pointing at it. */
export const renameRoleInBindings = async (
	organizationId: string,
	from: string,
	to: string,
	tx: Writer = db,
) => {
	await tx
		.update(abhashRoleBinding)
		.set({ role: to })
		.where(
			and(
				eq(abhashRoleBinding.organizationId, organizationId),
				eq(abhashRoleBinding.role, from),
			),
		);
};
