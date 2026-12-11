import { eq } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashRoleBinding,
	abhashTeam,
	abhashTeamMember,
	member,
} from "../../../db/schema";
import type { BindingScope } from "../../../db/schema/abhash-rbac";
import { statements } from "../../../lib/access-control";
import { isFlagEnabled } from "../flags";
import {
	flagsFrom,
	grantedBy,
	isPrivileged,
	legacyOverrides,
	type Role,
} from "./resolver";
import { loadRole, ORG_ROLE, SCOPED_RESOURCES } from "./roles";
import {
	ancestry,
	applicableBindings,
	type Binding,
	type ScopeRef,
} from "./scope";

/**
 * - `engine`: per-project access is off; applying turns it on.
 * - `flags`: it is on, but the permission flags still come from the legacy
 *   rules; applying makes them follow role bindings.
 * - `applied`: nothing is pending.
 */
export type PreviewMode = "engine" | "flags" | "applied";

export type ScopeChange = {
	/** "flags" is the organization-wide permission object the UI reads. */
	scopeType: "flags" | BindingScope;
	scopeId: string;
	gained: string[];
	lost: string[];
};

export type MemberChange = {
	memberId: string;
	userId: string;
	name: string;
	email: string;
	role: string;
	changes: ScopeChange[];
};

export type AccessPreview = {
	mode: PreviewMode;
	members: MemberChange[];
	/** Members checked, owners and admins included (they never change). */
	checked: number;
};

type MemberRow = typeof member.$inferSelect;

const LEGACY_LISTS: [keyof MemberRow, "project" | "environment" | "service"][] =
	[
		["accessedProjects", "project"],
		["accessedEnvironments", "environment"],
		["accessedServices", "service"],
	];

const flagKeys = (flags: Record<string, Record<string, boolean>>) =>
	new Set(
		Object.entries(flags).flatMap(([resource, actions]) =>
			Object.entries(actions)
				.filter(([, on]) => on)
				.map(([action]) => `${resource}:${action}`),
		),
	);

const scopedGrants = (
	roles: Role[],
	overrides: Record<string, Set<string>>,
) => {
	const out = new Set<string>();
	for (const [resource, actions] of Object.entries(statements)) {
		if (!SCOPED_RESOURCES.has(resource)) continue;
		for (const action of actions) {
			if (grantedBy(roles, overrides, resource, action)) {
				out.add(`${resource}:${action}`);
			}
		}
	}
	return out;
};

const diff = (before: Set<string>, after: Set<string>) => ({
	gained: [...after].filter((k) => !before.has(k)).sort(),
	lost: [...before].filter((k) => !after.has(k)).sort(),
});

/** The "@org" bindings syncLegacyBindings would write for a member. */
export const mirroredBindings = (row: MemberRow): Binding[] =>
	LEGACY_LISTS.flatMap(([column, scopeType]) =>
		((row[column] as string[] | null) ?? []).map((scopeId) => ({
			role: ORG_ROLE,
			scopeType,
			scopeId,
			inherit: false,
			subjectType: "user" as const,
			subjectId: row.userId,
		})),
	);

/** `orgRole`: the name is a member's organization role (see loadRole). */
type RoleLookup = (name: string, orgRole?: boolean) => Role | null;

/**
 * What changes for one member. Pure, so it can be tested without a database:
 * `chainOf` gives the ancestry of a scope, `roleOf` resolves role names.
 */
export const memberChanges = (input: {
	mode: Exclude<PreviewMode, "applied">;
	row: MemberRow;
	/** Bindings that apply to the member today: their own and their teams'. */
	bindings: Binding[];
	roleOf: RoleLookup;
	chainOf: (ref: ScopeRef) => ScopeRef[];
}): ScopeChange[] => {
	const { mode, row, roleOf, chainOf } = input;
	if (isPrivileged(row)) return [];
	const resolve = (name: string) =>
		name === ORG_ROLE ? roleOf(row.role, true) : roleOf(name);
	const rolesOf = (bindings: Binding[]) =>
		[...new Set(bindings.map((b) => b.role))]
			.map(resolve)
			.filter((r): r is Role => r !== null);
	const orgRole = resolve(ORG_ROLE);
	const orgRoles = orgRole ? [orgRole] : [];
	const overrides = legacyOverrides(row);

	// Turning the engine on replaces every legacy binding with a fresh mirror.
	const after =
		mode === "engine"
			? [
					...input.bindings.filter(
						(b) => !(b.subjectType === "user" && b.role === ORG_ROLE),
					),
					...mirroredBindings(row),
				]
			: input.bindings;

	const changes: ScopeChange[] = [];
	const flagsBefore = flagKeys(
		flagsFrom({
			privileged: false,
			orgRoles,
			bindingRoles: orgRoles,
			overrides,
		}),
	);
	const flagsAfter = flagKeys(
		flagsFrom({
			privileged: false,
			orgRoles,
			bindingRoles: rolesOf(after),
			overrides,
		}),
	);
	const flagDiff = diff(flagsBefore, flagsAfter);
	if (flagDiff.gained.length || flagDiff.lost.length) {
		changes.push({ scopeType: "flags", scopeId: "", ...flagDiff });
	}

	// With the engine already on, routers use the bindings today; only the
	// flags move.
	if (mode !== "engine") return changes;

	const scopes = new Map<string, ScopeRef>();
	for (const b of after) {
		if (
			b.scopeType === "organization" ||
			b.scopeType === "project" ||
			b.scopeType === "environment" ||
			b.scopeType === "service"
		) {
			scopes.set(`${b.scopeType}:${b.scopeId}`, {
				type: b.scopeType,
				id: b.scopeId,
			});
		}
	}
	const legacyGrants = orgRoles.length
		? scopedGrants(orgRoles, overrides)
		: new Set<string>();
	for (const ref of scopes.values()) {
		const listed = LEGACY_LISTS.some(
			([column, type]) =>
				type === ref.type &&
				((row[column] as string[] | null) ?? []).includes(ref.id),
		);
		const before = listed ? legacyGrants : new Set<string>();
		const applicable = applicableBindings(after, chainOf(ref));
		const now = applicable.length
			? scopedGrants(rolesOf(applicable), overrides)
			: new Set<string>();
		const scopeDiff = diff(before, now);
		if (scopeDiff.gained.length || scopeDiff.lost.length) {
			changes.push({ scopeType: ref.type, scopeId: ref.id, ...scopeDiff });
		}
	}
	return changes;
};

/** Every member whose effective access changes when the pending switch is applied. */
export const previewAccessChange = async (
	organizationId: string,
): Promise<AccessPreview> => {
	const engineOn = await isFlagEnabled("rbac.v2");
	const flagsOn = await isFlagEnabled("rbac.v2.flags");
	const mode: PreviewMode = !engineOn
		? "engine"
		: flagsOn
			? "applied"
			: "flags";

	const rows = await db.query.member.findMany({
		where: eq(member.organizationId, organizationId),
		with: {
			user: { columns: { firstName: true, lastName: true, email: true } },
		},
	});
	if (mode === "applied") return { mode, members: [], checked: rows.length };

	const [bindingRows, teamRows] = await Promise.all([
		db.query.abhashRoleBinding.findMany({
			where: eq(abhashRoleBinding.organizationId, organizationId),
		}),
		db
			.select({ teamId: abhashTeam.id, userId: abhashTeamMember.userId })
			.from(abhashTeamMember)
			.innerJoin(abhashTeam, eq(abhashTeam.id, abhashTeamMember.teamId))
			.where(eq(abhashTeam.organizationId, organizationId)),
	]);

	const roles = new Map<string, Role | null>();
	for (const name of new Set(bindingRows.map((b) => b.role))) {
		if (name !== ORG_ROLE)
			roles.set(name, await loadRole(name, organizationId));
	}
	for (const name of new Set(rows.map((r) => r.role))) {
		roles.set(
			`org:${name}`,
			await loadRole(name, organizationId, { orgRole: true }),
		);
	}
	const roleOf: RoleLookup = (name, orgRole) =>
		roles.get(orgRole ? `org:${name}` : name) ?? null;

	const chains = new Map<string, ScopeRef[]>();
	const scopeRefs = new Map<string, ScopeRef>();
	const remember = (type: BindingScope, id: string) => {
		if (type === "server" || type === "gitProvider") return;
		scopeRefs.set(`${type}:${id}`, { type, id });
	};
	for (const b of bindingRows) remember(b.scopeType, b.scopeId);
	if (mode === "engine") {
		for (const r of rows) {
			for (const b of mirroredBindings(r)) remember(b.scopeType, b.scopeId);
		}
	}
	for (const [key, ref] of scopeRefs) {
		chains.set(key, ref.type === "organization" ? [ref] : await ancestry(ref));
	}
	const chainOf = (ref: ScopeRef) =>
		chains.get(`${ref.type}:${ref.id}`) ?? [
			ref,
			{ type: "organization", id: "" },
		];

	const teamsOf = new Map<string, string[]>();
	for (const t of teamRows) {
		teamsOf.set(t.userId, [...(teamsOf.get(t.userId) ?? []), t.teamId]);
	}

	const members: MemberChange[] = [];
	for (const row of rows) {
		const teams = new Set(teamsOf.get(row.userId) ?? []);
		const bindings: Binding[] = bindingRows
			.filter((b) =>
				b.subjectType === "user"
					? b.subjectId === row.userId
					: teams.has(b.subjectId),
			)
			.map((b) => ({
				role: b.role,
				scopeType: b.scopeType,
				scopeId: b.scopeId,
				inherit: b.inherit,
				subjectType: b.subjectType,
				subjectId: b.subjectId,
			}));
		const changes = memberChanges({ mode, row, bindings, roleOf, chainOf });
		if (changes.length === 0) continue;
		members.push({
			memberId: row.id,
			userId: row.userId,
			name: `${row.user.firstName} ${row.user.lastName}`.trim(),
			email: row.user.email,
			role: row.role,
			changes,
		});
	}
	return { mode, members, checked: rows.length };
};
