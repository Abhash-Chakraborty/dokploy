import { db } from "@dokploy/server/db";
import {
	abhashDevopsAccess,
	member,
	organization,
	session,
	user,
} from "@dokploy/server/db/schema";
import {
	assertDevops,
	type DevopsArea,
	decideDevopsAccess,
	endDevopsAccess,
	grantDevopsAccess,
	requestDevopsAccess,
} from "@dokploy/server/services/abhash/devops";
import { eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const now = () => new Date().toISOString();
const orgId = `devops-test-${nanoid(6)}`;
const ownerId = `${orgId}-owner`;
const adminId = `${orgId}-admin`;
const userIds = [ownerId, adminId];

const mkUser = (id: string) =>
	db.insert(user).values({
		id,
		email: `${id}@sandbox.test`,
		emailVerified: true,
		expirationDate: now(),
		createdAt2: now(),
		updatedAt: new Date(),
	} as never);

const mkSession = async (
	userId: string,
	opts: { verifiedMinutesAgo?: number; impersonatedBy?: string } = {},
) => {
	const id = nanoid();
	const minutesAgo = opts.verifiedMinutesAgo ?? 0;
	const at = new Date(Date.now() - minutesAgo * 60_000);
	await db.insert(session).values({
		id,
		token: nanoid(32),
		userId,
		createdAt: at,
		updatedAt: at,
		expiresAt: new Date(Date.now() + 3_600_000),
		activeOrganizationId: orgId,
		impersonatedBy: opts.impersonatedBy ?? null,
	} as never);
	return id;
};

const outcome = async (
	userId: string,
	area: DevopsArea,
	opts: { sessionId?: string; viaKey?: boolean } = {},
) => {
	try {
		await assertDevops(
			{
				userId,
				organizationId: orgId,
				sessionId: opts.sessionId ?? (await mkSession(userId)),
				viaKey: !!opts.viaKey,
			},
			area,
		);
		return "allow";
	} catch (error) {
		return (error as Error).message === "SENSITIVE_VERIFICATION_REQUIRED"
			? "confirm"
			: "deny";
	}
};

beforeAll(async () => {
	for (const id of userIds) await mkUser(id);
	await db.insert(organization).values({
		id: orgId,
		name: "DevOps test",
		ownerId,
		createdAt: new Date(),
	});
	for (const [userId, role] of [
		[ownerId, "owner"],
		[adminId, "admin"],
	]) {
		await db.insert(member).values({
			id: nanoid(),
			organizationId: orgId,
			userId,
			role,
			createdAt: new Date(),
		} as never);
	}
});

afterAll(async () => {
	await db.delete(organization).where(eq(organization.id, orgId));
	await db.delete(user).where(inArray(user.id, userIds));
});

describe("the owner", () => {
	it("uses every area without confirming again", async () => {
		const stale = await mkSession(ownerId, { verifiedMinutesAgo: 60 });
		for (const area of ["shell", "network", "platform", "access"] as const) {
			expect(await outcome(ownerId, area, { sessionId: stale })).toBe("allow");
		}
	});

	it("can't use them with a key", async () => {
		expect(await outcome(ownerId, "shell", { viaKey: true })).toBe("deny");
	});

	it("can't use them while someone impersonates them", async () => {
		const sessionId = await mkSession(ownerId, { impersonatedBy: adminId });
		expect(await outcome(ownerId, "shell", { sessionId })).toBe("deny");
	});
});

describe("an admin", () => {
	it("is refused without access", async () => {
		expect(await outcome(adminId, "shell")).toBe("deny");
		expect(await outcome(adminId, "network")).toBe("deny");
	});

	it("is still refused while a request waits", async () => {
		const row = await requestDevopsAccess({
			organizationId: orgId,
			userId: adminId,
			areas: ["shell"],
			minutes: 60,
			reason: "logs on the host",
		});
		expect(await outcome(adminId, "shell")).toBe("deny");
		await decideDevopsAccess({
			organizationId: orgId,
			id: row.id,
			approve: false,
			decidedBy: ownerId,
		});
		expect(await outcome(adminId, "shell")).toBe("deny");
	});

	it("gets only the approved area, and confirms it is them", async () => {
		const row = await requestDevopsAccess({
			organizationId: orgId,
			userId: adminId,
			areas: ["shell"],
			minutes: 60,
			reason: "logs on the host",
		});
		await decideDevopsAccess({
			organizationId: orgId,
			id: row.id,
			approve: true,
			decidedBy: ownerId,
			minutes: 30,
		});
		expect(await outcome(adminId, "shell")).toBe("allow");
		expect(await outcome(adminId, "network")).toBe("deny");
		const stale = await mkSession(adminId, { verifiedMinutesAgo: 30 });
		expect(await outcome(adminId, "shell", { sessionId: stale })).toBe(
			"confirm",
		);
		expect(await outcome(adminId, "shell", { viaKey: true })).toBe("deny");

		await endDevopsAccess({
			organizationId: orgId,
			id: row.id,
			endedBy: ownerId,
		});
		expect(await outcome(adminId, "shell")).toBe("deny");
	});

	it("loses a grant when its time is up", async () => {
		const row = await grantDevopsAccess({
			organizationId: orgId,
			userId: adminId,
			areas: ["platform"],
			minutes: 30,
			grantedBy: ownerId,
		});
		expect(await outcome(adminId, "platform")).toBe("allow");
		await db
			.update(abhashDevopsAccess)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(abhashDevopsAccess.id, row.id));
		expect(await outcome(adminId, "platform")).toBe("deny");
	});

	it("keeps a standing DevOps mark until it is removed", async () => {
		const row = await grantDevopsAccess({
			organizationId: orgId,
			userId: adminId,
			areas: ["network"],
			minutes: null,
			grantedBy: ownerId,
		});
		expect(await outcome(adminId, "network")).toBe("allow");
		await endDevopsAccess({
			organizationId: orgId,
			id: row.id,
			endedBy: ownerId,
		});
		expect(await outcome(adminId, "network")).toBe("deny");
	});
});
