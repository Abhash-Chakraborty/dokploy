import { db } from "@dokploy/server/db";
import {
	abhashRoleBinding,
	applications,
	environments,
	member,
	organization,
	organizationRole,
	projects,
	user,
} from "@dokploy/server/db/schema";
import { setSetting } from "@dokploy/server/services/abhash/flags";
import { pinOrgBindings } from "@dokploy/server/services/abhash/rbac";
import {
	addNewProject,
	addNewService,
	checkProjectAccess,
	checkServiceAccess,
	checkServicePermissionAndAccess,
} from "@dokploy/server/services/permission";
import { and, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const now = () => new Date().toISOString();
const orgId = `creator-test-${nanoid(6)}`;
const ownerId = `${orgId}-owner`;
const builderId = `${orgId}-builder`;
const legacyId = `${orgId}-legacy`;
const devId = `${orgId}-dev`;
const userIds = [ownerId, builderId, legacyId, devId];

// A custom organization role like the one that let a member create projects
// and, through it, reach into everyone else's.
const BUILDER = "Builder";
const builderRights = {
	project: ["create", "delete"],
	environment: ["create", "read", "delete"],
	service: ["create", "read", "delete"],
	deployment: ["read", "create", "cancel"],
};

const P = { mine: `${orgId}-mine`, other: `${orgId}-other` };
const svc = (project: string, i: number) => `${project}-s${i}`;

const ctxFor = (userId: string) => ({
	user: { id: userId },
	session: { activeOrganizationId: orgId, id: nanoid() },
});

const outcome = async (fn: () => Promise<unknown>) => {
	try {
		await fn();
		return "allow";
	} catch {
		return "deny";
	}
};

const grantsOf = (userId: string) =>
	db.query.abhashRoleBinding.findMany({
		where: and(
			eq(abhashRoleBinding.organizationId, orgId),
			eq(abhashRoleBinding.subjectId, userId),
		),
	});

const mkUser = (id: string) =>
	db.insert(user).values({
		id,
		email: `${id}@sandbox.test`,
		emailVerified: true,
		expirationDate: now(),
		createdAt2: now(),
		updatedAt: new Date(),
	} as never);

const mkMember = (userId: string, role: string) =>
	db.insert(member).values({
		id: nanoid(),
		organizationId: orgId,
		userId,
		role,
		createdAt: new Date(),
	} as never);

beforeAll(async () => {
	for (const id of userIds) await mkUser(id);
	await db.insert(organization).values({
		id: orgId,
		name: "Creator test",
		ownerId,
		createdAt: new Date(),
	});
	await db.insert(organizationRole).values({
		organizationId: orgId,
		role: BUILDER,
		permission: JSON.stringify(builderRights),
	});
	await mkMember(ownerId, "owner");
	await mkMember(builderId, BUILDER);
	await mkMember(legacyId, "member");
	await mkMember(devId, "member");
	for (const projectId of Object.values(P)) {
		await db.insert(projects).values({
			projectId,
			name: projectId,
			organizationId: orgId,
			createdAt: now(),
		} as never);
		await db.insert(environments).values({
			environmentId: `${projectId}-prod`,
			name: "production",
			projectId,
			createdAt: now(),
		} as never);
		for (const i of [0, 1]) {
			await db.insert(applications).values({
				applicationId: svc(projectId, i),
				name: svc(projectId, i),
				appName: svc(projectId, i),
				environmentId: `${projectId}-prod`,
				createdAt: now(),
			} as never);
		}
	}
	await setSetting("rbac.v2", true);
	await setSetting("rbac.v2.flags", true);
});

afterAll(async () => {
	await setSetting("rbac.v2", false);
	await db.delete(organization).where(eq(organization.id, orgId));
	await db.delete(user).where(inArray(user.id, userIds));
});

describe("a member who creates a project", () => {
	it("becomes its project admin, not an '@org' holder", async () => {
		await addNewProject(ctxFor(builderId), P.mine);
		const grants = await grantsOf(builderId);
		expect(
			grants.map((g) => [g.role, g.scopeType, g.scopeId, g.inherit]),
		).toEqual([["project-admin", "project", P.mine, true]]);
	});

	it("manages that project and nothing else", async () => {
		const ctx = ctxFor(builderId);
		expect(await outcome(() => checkServiceAccess(ctx, P.mine, "create"))).toBe(
			"allow",
		);
		expect(
			await outcome(() =>
				checkServicePermissionAndAccess(ctx, svc(P.mine, 0), {
					deployment: ["create"],
				}),
			),
		).toBe("allow");
		expect(await outcome(() => checkProjectAccess(ctx, "delete", P.mine))).toBe(
			"allow",
		);

		expect(
			await outcome(() => checkServiceAccess(ctx, P.other, "create")),
		).toBe("deny");
		expect(
			await outcome(() =>
				checkServicePermissionAndAccess(ctx, svc(P.other, 0), {
					deployment: ["create"],
				}),
			),
		).toBe("deny");
		expect(
			await outcome(() => checkProjectAccess(ctx, "delete", P.other)),
		).toBe("deny");
	});

	it("gets no extra grant for a service the project already covers", async () => {
		await addNewService(ctxFor(builderId), svc(P.mine, 1));
		expect(
			(await grantsOf(builderId)).filter((g) => g.scopeType === "service"),
		).toEqual([]);
	});
});

describe("creating inside a project granted without inheritance", () => {
	it("copies the role that allowed it, never the organization role", async () => {
		await db.insert(abhashRoleBinding).values({
			organizationId: orgId,
			subjectType: "user",
			subjectId: devId,
			role: "developer",
			scopeType: "project",
			scopeId: P.other,
			inherit: false,
		});
		await addNewService(ctxFor(devId), svc(P.other, 1));
		const onService = (await grantsOf(devId)).filter(
			(g) => g.scopeType === "service",
		);
		expect(onService.map((g) => [g.role, g.scopeId, g.inherit])).toEqual([
			["developer", svc(P.other, 1), false],
		]);
	});
});

describe("changing a member's role", () => {
	it("leaves what they can do on their existing grants as it was", async () => {
		await db.insert(abhashRoleBinding).values({
			organizationId: orgId,
			subjectType: "user",
			subjectId: legacyId,
			role: "@org",
			scopeType: "service",
			scopeId: svc(P.other, 0),
			inherit: false,
			source: "legacy",
		});
		const canDelete = () =>
			outcome(() =>
				checkServiceAccess(ctxFor(legacyId), svc(P.other, 0), "delete"),
			);
		expect(await canDelete()).toBe("deny");

		expect(await pinOrgBindings(orgId, legacyId, "member")).toBe(1);
		await db
			.update(member)
			.set({ role: BUILDER })
			.where(
				and(eq(member.userId, legacyId), eq(member.organizationId, orgId)),
			);

		expect(await canDelete()).toBe("deny");
		expect(
			await outcome(() =>
				checkServiceAccess(ctxFor(legacyId), svc(P.other, 0), "read"),
			),
		).toBe("allow");
		expect((await grantsOf(legacyId)).map((g) => [g.role, g.source])).toEqual([
			["member", "manual"],
		]);
	});

	it("does nothing for owners and admins, whose grants never applied", async () => {
		expect(await pinOrgBindings(orgId, ownerId, "owner")).toBe(0);
	});
});
