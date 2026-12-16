import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../../db";
import { abhashTeam, member, server } from "../../../db/schema";
import { statements } from "../../../lib/access-control";
import {
	BINDING_ROLES,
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
} from "./scope";

/** Whether a member may pick a server or git provider, and why. */
export type UseExplanation = {
	usable: boolean;
	reserved: boolean;
	via: string[];
	/** Grants that would reach it but don't, and why. */
	ignored: string[];
};

type LoadRole = (name: string) => Promise<Awaited<ReturnType<typeof loadRole>>>;

const roleName = (name: string, orgRole: string) =>
	name === ORG_ROLE
		? `${orgRole} (org role)`
		: (BINDING_ROLES[name as keyof typeof BINDING_ROLES]?.label ?? name);

const explainUse = async (
	orgRole: string,
	target: { type: "server" | "gitProvider"; id: string },
	bindings: Binding[],
	role: LoadRole,
): Promise<UseExplanation> => {
	const reserved =
		target.type === "server" &&
		!!(
			await db.query.server.findFirst({
				where: eq(server.serverId, target.id),
				columns: { reserved: true },
			})
		)?.reserved;
	const teamIds = [
		...new Set(
			bindings.filter((b) => b.subjectType === "team").map((b) => b.subjectId),
		),
	];
	const teams = teamIds.length
		? await db.query.abhashTeam.findMany({
				where: inArray(abhashTeam.id, teamIds),
				columns: { id: true, name: true },
			})
		: [];
	const who = (b: Binding) =>
		b.subjectType === "team"
			? `team ${teams.find((t) => t.id === b.subjectId)?.name ?? "(deleted)"}`
			: "direct";
	const noun = target.type === "server" ? "server" : "git provider";
	const via: string[] = [];
	const ignored: string[] = [];
	for (const b of bindings) {
		if (b.scopeType === target.type && b.scopeId === target.id) {
			via.push(`${who(b)} grant on this ${noun}`);
		}
	}
	const resource = target.type === "server" ? "server" : "gitProviders";
	for (const b of bindings) {
		if (b.scopeType !== "organization" || !b.inherit) continue;
		const r = await role(b.role);
		if (!r || !roleGrants(r, resource, "read")) continue;
		const line = `${who(b)} ${roleName(b.role, orgRole)} on all projects`;
		if (reserved)
			ignored.push(`${line}: grants on all projects skip reserved servers`);
		else via.push(line);
	}
	return { usable: via.length > 0, reserved, via, ignored };
};

/**
 * What a member can do at a scope, and which bindings grant it. Powers the
 * admin "effective access" view; authorization itself goes through the
 * resolver.
 */
export const explainAccess = async (
	userId: string,
	organizationId: string,
	target: ScopeRef,
) => {
	const row = await db.query.member.findFirst({
		where: and(
			eq(member.userId, userId),
			eq(member.organizationId, organizationId),
		),
	});
	if (!row) return null;
	const privileged = row.role === "owner" || row.role === "admin";
	const chain = await ancestry(target);
	const all = privileged ? [] : await bindingsFor(userId, organizationId);
	const applicable = applicableBindings(all, chain);

	const grants: Record<string, { action: string; via: string[] }[]> = {};
	const roleCache = new Map<string, Awaited<ReturnType<typeof loadRole>>>();
	const role = async (name: string) => {
		if (!roleCache.has(name)) {
			roleCache.set(
				name,
				name === ORG_ROLE
					? await loadRole(row.role, organizationId, { orgRole: true })
					: await loadRole(name, organizationId),
			);
		}
		return roleCache.get(name) ?? null;
	};

	if (target.type === "server" || target.type === "gitProvider") {
		return {
			role: row.role,
			privileged,
			chain,
			bindings: applicable,
			grants: {} as Record<string, { action: string; via: string[] }[]>,
			use: privileged
				? {
						usable: true,
						reserved: false,
						via: [`organization role: ${row.role}`],
						ignored: [],
					}
				: await explainUse(
						row.role,
						{ type: target.type, id: target.id },
						all,
						role,
					),
		};
	}

	for (const [resource, actions] of Object.entries(statements)) {
		if (!SCOPED_RESOURCES.has(resource)) continue;
		for (const action of actions) {
			const via: string[] = [];
			if (privileged) {
				via.push(`organization role: ${row.role}`);
			} else {
				for (const b of applicable) {
					const r = await role(b.role);
					if (r && roleGrants(r, resource, action)) {
						const who = b.subjectType === "team" ? "team" : "direct";
						const name =
							b.role === ORG_ROLE ? `${row.role} (org role)` : b.role;
						via.push(
							`${who} ${name} on ${b.scopeType}${b.inherit ? "" : " (this item only)"}`,
						);
					}
				}
			}
			if (via.length) {
				grants[resource] ??= [];
				grants[resource].push({ action, via });
			}
		}
	}
	return {
		role: row.role,
		privileged,
		chain,
		bindings: applicable,
		grants,
		use: null as UseExplanation | null,
	};
};
