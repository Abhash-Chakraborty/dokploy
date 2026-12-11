import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { db } from "../../../db";
import {
	gitProvider,
	organizationRole,
	projects,
	server,
} from "../../../db/schema";
import type { BindingScope } from "../../../db/schema/abhash-rbac";
import { BINDING_ROLES } from "./roles";
import { ancestry } from "./scope";

const notFound = (what: string) =>
	new TRPCError({ code: "NOT_FOUND", message: `${what} not found` });

/** Rejects a scope that does not exist or belongs to another organization. */
export const assertScopeInOrg = async (
	organizationId: string,
	type: BindingScope,
	id: string,
): Promise<void> => {
	if (type === "organization") return;
	let ok = false;
	if (type === "project" || type === "environment" || type === "service") {
		const chain = await ancestry({ type, id });
		const projectId = chain.find((ref) => ref.type === "project")?.id;
		// ancestry() only reaches the project when the target exists.
		if (projectId && (type === "project" || chain.length > 2)) {
			const p = await db.query.projects.findFirst({
				where: eq(projects.projectId, projectId),
				columns: { organizationId: true },
			});
			ok = p?.organizationId === organizationId;
		}
	} else if (type === "server") {
		const s = await db.query.server.findFirst({
			where: eq(server.serverId, id),
			columns: { organizationId: true },
		});
		ok = s?.organizationId === organizationId;
	} else {
		const g = await db.query.gitProvider.findFirst({
			where: eq(gitProvider.gitProviderId, id),
			columns: { organizationId: true },
		});
		ok = g?.organizationId === organizationId;
	}
	if (!ok) throw notFound("Scope");
};

/** A role that can be granted per scope: built in, or the organization's own. */
export const assertBindingRole = async (
	organizationId: string,
	role: string,
) => {
	if (role in BINDING_ROLES) return;
	const custom = await db.query.organizationRole.findFirst({
		where: and(
			eq(organizationRole.organizationId, organizationId),
			eq(organizationRole.role, role),
		),
		columns: { id: true },
	});
	if (!custom) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `Unknown role "${role}"`,
		});
	}
};
