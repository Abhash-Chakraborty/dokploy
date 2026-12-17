import { readFileSync } from "node:fs";
import path from "node:path";
import { db } from "@dokploy/server/db";
import {
	abhashMemberMeta,
	abhashRoleBinding,
	applications,
	environments,
	member,
	organization,
	projects,
	user,
} from "@dokploy/server/db/schema";
import { auth, validateRequest } from "@dokploy/server/lib/auth";
import { setSetting } from "@dokploy/server/services/abhash/flags";
import {
	grantMirrored,
	switchRbacV2,
} from "@dokploy/server/services/abhash/rbac";
import { suspendUser } from "@dokploy/server/services/abhash/suspension";
import {
	addNewService,
	checkPermission,
	checkServiceAccess,
	checkServicePermissionAndAccess,
} from "@dokploy/server/services/permission";
import {
	createApiKey,
	createOrganizationUserWithCredentials,
} from "@dokploy/server/services/user";
import { and, eq, inArray, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const now = () => new Date().toISOString();
const orgId = `keys-test-${nanoid(6)}`;
const ownerId = `${orgId}-owner`;
const devId = `${orgId}-dev`;
const userIds = [ownerId, devId];

// GIS and Ballon are granted; Other stands in for everything the member was
// never given (Merkdesk, Edge, Platform on the server this came from).
const P = {
	gis: `${orgId}-gis`,
	ballon: `${orgId}-ballon`,
	other: `${orgId}-other`,
};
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

const mkUser = async (id: string) => {
	await db.insert(user).values({
		id,
		email: `${id}@sandbox.test`,
		emailVerified: true,
		expirationDate: now(),
		createdAt2: now(),
		updatedAt: new Date(),
	} as never);
};

const mkMember = async (userId: string, role: string) => {
	const id = nanoid();
	await db.insert(member).values({
		id,
		organizationId: orgId,
		userId,
		role,
		createdAt: new Date(),
	} as never);
	return id;
};

const keyRequest = (key: string) =>
	validateRequest({ headers: { "x-api-key": key } } as never);

let devMemberId = "";

beforeAll(async () => {
	await mkUser(ownerId);
	await mkUser(devId);
	await db.insert(organization).values({
		id: orgId,
		name: "Keys test",
		ownerId,
		createdAt: new Date(),
	});
	await mkMember(ownerId, "owner");
	devMemberId = await mkMember(devId, "member");
	for (const projectId of Object.values(P)) {
		await db.insert(projects).values({
			projectId,
			name: projectId,
			organizationId: orgId,
			createdAt: now(),
		} as never);
		const environmentId = `${projectId}-prod`;
		await db.insert(environments).values({
			environmentId,
			name: "production",
			projectId,
			createdAt: now(),
		} as never);
		for (const i of [0, 1]) {
			await db.insert(applications).values({
				applicationId: svc(projectId, i),
				name: svc(projectId, i),
				appName: svc(projectId, i),
				environmentId,
				createdAt: now(),
			} as never);
		}
	}
	await db.insert(abhashRoleBinding).values(
		[P.gis, P.ballon].map((scopeId) => ({
			organizationId: orgId,
			subjectType: "user" as const,
			subjectId: devId,
			role: "project-admin",
			scopeType: "project" as const,
			scopeId,
		})),
	);
	await setSetting("rbac.v2", true);
	await setSetting("rbac.v2.flags", true);
});

afterAll(async () => {
	await setSetting("rbac.v2", false);
	await db.delete(organization).where(eq(organization.id, orgId));
	await db.delete(user).where(inArray(user.id, userIds));
});

describe("a member's personal API key", () => {
	let key = "";

	beforeAll(async () => {
		const created = await createApiKey(devId, {
			name: "agent",
			metadata: { organizationId: orgId },
		});
		key = created.key;
	});

	it("authenticates as the member, with the member's role", async () => {
		const result = await keyRequest(key);
		expect(result.user?.id).toBe(devId);
		expect(result.user?.role).toBe("member");
		expect(result.session?.activeOrganizationId).toBe(orgId);
	});

	it("reaches what the member was granted and nothing else", async () => {
		const result = await keyRequest(key);
		const ctx = {
			user: { id: result.user?.id as string },
			session: { activeOrganizationId: orgId, id: nanoid() },
		};
		expect(
			await outcome(() => checkServiceAccess(ctx, svc(P.gis, 0), "read")),
		).toBe("allow");
		expect(
			await outcome(() => checkServiceAccess(ctx, svc(P.other, 0), "read")),
		).toBe("deny");
		expect(
			await outcome(() => checkPermission(ctx, { server: ["read"] })),
		).toBe("deny");
		expect(
			await outcome(() => checkPermission(ctx, { member: ["update"] })),
		).toBe("deny");
	});

	it("stops at once when an admin switches keys off, and comes back", async () => {
		await db
			.insert(abhashMemberMeta)
			.values({ memberId: devMemberId, apiKeysOff: true })
			.onConflictDoUpdate({
				target: abhashMemberMeta.memberId,
				set: { apiKeysOff: true },
			});
		expect((await keyRequest(key)).user).toBeNull();
		expect(
			await outcome(() => checkPermission(ctxFor(devId), { api: ["read"] })),
		).toBe("deny");

		await db
			.update(abhashMemberMeta)
			.set({ apiKeysOff: false })
			.where(eq(abhashMemberMeta.memberId, devMemberId));
		expect((await keyRequest(key)).user?.id).toBe(devId);
	});

	it("keeps working under the legacy engine, which never checked keys", async () => {
		await db
			.update(abhashMemberMeta)
			.set({ apiKeysOff: true })
			.where(eq(abhashMemberMeta.memberId, devMemberId));
		await setSetting("rbac.v2", false);
		expect((await keyRequest(key)).user?.id).toBe(devId);
		await setSetting("rbac.v2", true);
		await db
			.update(abhashMemberMeta)
			.set({ apiKeysOff: false })
			.where(eq(abhashMemberMeta.memberId, devMemberId));
	});

	it("stops when the member is suspended", async () => {
		const otherId = `${orgId}-suspended`;
		userIds.push(otherId);
		await mkUser(otherId);
		await mkMember(otherId, "member");
		const { key: theirs } = await createApiKey(otherId, {
			name: "agent",
			metadata: { organizationId: orgId },
		});
		expect((await keyRequest(theirs)).user?.id).toBe(otherId);
		await suspendUser({ userId: otherId, actorId: ownerId, source: "manual" });
		expect((await keyRequest(theirs)).user).toBeNull();
	});

	it("stops when the member is removed", async () => {
		const goneId = `${orgId}-removed`;
		userIds.push(goneId);
		await mkUser(goneId);
		const goneMember = await mkMember(goneId, "member");
		const { key: theirs } = await createApiKey(goneId, {
			name: "agent",
			metadata: { organizationId: orgId },
		});
		expect((await keyRequest(theirs)).user?.id).toBe(goneId);
		await db.delete(member).where(eq(member.id, goneMember));
		expect((await keyRequest(theirs)).user).toBeNull();
	});
});

describe("stale legacy lists", () => {
	const migration = readFileSync(
		path.resolve(
			__dirname,
			"../../drizzle/0262_abhash_legacy_lists_rebuild.sql",
		),
		"utf8",
	);
	const runMigration = () => db.execute(sql.raw(migration));
	const listsOf = async () => {
		const row = await db.query.member.findFirst({
			where: eq(member.id, devMemberId),
		});
		return {
			projects: row?.accessedProjects,
			environments: row?.accessedEnvironments,
			services: row?.accessedServices,
		};
	};
	const reach = async () => {
		const out: Record<string, string> = {};
		for (const projectId of Object.values(P)) {
			for (const i of [0, 1]) {
				const id = svc(projectId, i);
				out[id] = await outcome(() =>
					checkServicePermissionAndAccess(ctxFor(devId), id, {
						deployment: ["create"],
					}),
				);
			}
		}
		return out;
	};
	const onlyGrantedProjects = {
		[svc(P.gis, 0)]: "allow",
		[svc(P.gis, 1)]: "allow",
		[svc(P.ballon, 0)]: "allow",
		[svc(P.ballon, 1)]: "allow",
		[svc(P.other, 0)]: "deny",
		[svc(P.other, 1)]: "deny",
	};
	// What creating one service used to leave behind: the creator's whole
	// computed access at that moment (here a since-removed org-wide viewer
	// grant), duplicated new id included.
	const contaminate = () =>
		db
			.update(member)
			.set({
				accessedServices: [
					svc(P.other, 0),
					svc(P.gis, 0),
					svc(P.other, 1),
					svc(P.gis, 0),
				],
			})
			.where(eq(member.id, devMemberId));

	it("creating a service writes neither the lists nor a grant the project already gives", async () => {
		await addNewService(ctxFor(devId), svc(P.gis, 0));
		expect((await listsOf()).services).toEqual([]);
		const grants = await db.query.abhashRoleBinding.findMany({
			where: and(
				eq(abhashRoleBinding.subjectId, devId),
				eq(abhashRoleBinding.scopeType, "service"),
			),
		});
		expect(grants).toEqual([]);
		// The grant older versions left behind, which the cleanup below keeps.
		await grantMirrored(orgId, devId, [
			{ scopeType: "service", scopeId: svc(P.gis, 0) },
		]);
	});

	it("the cleanup keeps only what a grant backs, and is idempotent", async () => {
		await contaminate();
		await runMigration();
		const once = await listsOf();
		expect(once).toEqual({
			projects: [],
			environments: [],
			services: [svc(P.gis, 0)],
		});
		await runMigration();
		expect(await listsOf()).toEqual(once);
		expect(await reach()).toEqual(onlyGrantedProjects);
	});

	it("the cleanup leaves lists alone while the legacy engine runs", async () => {
		await setSetting("rbac.v2", false);
		await contaminate();
		await runMigration();
		expect((await listsOf()).services).toHaveLength(4);
		await setSetting("rbac.v2", true);
		await runMigration();
	});

	it("turning the engine on again does not mirror stale lists", async () => {
		await contaminate();
		expect(await switchRbacV2(true)).toBe(0);
		expect(await reach()).toEqual(onlyGrantedProjects);
	});

	it("turning it off and on again ends with exactly the granted projects", async () => {
		await contaminate();
		await switchRbacV2(false);
		expect((await listsOf()).services).toEqual([svc(P.gis, 0)]);
		await switchRbacV2(true);
		expect(await reach()).toEqual(onlyGrantedProjects);
		const mirrored = await db.query.abhashRoleBinding.findMany({
			where: and(
				eq(abhashRoleBinding.subjectId, devId),
				eq(abhashRoleBinding.source, "legacy"),
			),
		});
		expect(mirrored.map((b) => b.scopeId)).toEqual([svc(P.gis, 0)]);
	});
});

describe("reassigning under role bindings", () => {
	it("grants the target the services instead of writing the lists", async () => {
		const { reassignResources } = await import(
			"@dokploy/server/services/assignment"
		);
		const heirId = `${orgId}-heir`;
		userIds.push(heirId);
		await mkUser(heirId);
		const heirMember = await mkMember(heirId, "member");
		const given = svc(P.other, 1);
		await reassignResources({
			organizationId: orgId,
			targetUserId: heirId,
			projectIds: [],
			environmentIds: [],
			services: [{ id: given, type: "application" }],
		});
		const row = await db.query.member.findFirst({
			where: eq(member.id, heirMember),
		});
		expect(row?.accessedServices).toEqual([]);
		expect(
			await outcome(() => checkServiceAccess(ctxFor(heirId), given, "read")),
		).toBe("allow");
		expect(
			await outcome(() =>
				checkServiceAccess(ctxFor(heirId), svc(P.other, 0), "read"),
			),
		).toBe("deny");
	});
});

describe("a member added with a password", () => {
	it("can sign in with it", async () => {
		const email = `${orgId}-pw@example.test`;
		const password = "Sandbox-pass-123";
		const created = await createOrganizationUserWithCredentials({
			organizationId: orgId,
			email,
			password,
			role: "member",
		});
		userIds.push(created.userId);
		const base = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
		const res = await auth.handler(
			new Request(`${base}/api/auth/sign-in/email`, {
				method: "POST",
				headers: { "content-type": "application/json", origin: base },
				body: JSON.stringify({ email, password }),
			}),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { user: { id: string } };
		expect(body.user.id).toBe(created.userId);
	});
});
