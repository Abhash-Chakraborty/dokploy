import { db } from "@dokploy/server/db";
import {
	abhashDevopsAccess,
	abhashInbox,
	member,
	organization,
	session,
	user,
} from "@dokploy/server/db/schema";
import {
	assertDevops,
	devopsAreaOfError,
	expireDevopsAccess,
	grantDevopsAccess,
} from "@dokploy/server/services/abhash/devops";
import {
	clearInbox,
	inboxForEvent,
	listInbox,
	markInboxRead,
	pushInbox,
	settleInboxRef,
} from "@dokploy/server/services/abhash/inbox";
import { and, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const now = () => new Date().toISOString();
const orgId = `inbox-test-${nanoid(6)}`;
const ownerId = `${orgId}-owner`;
const adminId = `${orgId}-admin`;
const memberId = `${orgId}-member`;
const userIds = [ownerId, adminId, memberId];

const recipients = async (event: string) =>
	(
		await db.query.abhashInbox.findMany({
			where: and(
				eq(abhashInbox.organizationId, orgId),
				eq(abhashInbox.event, event),
			),
			columns: { userId: true },
		})
	)
		.map((r) => r.userId)
		.sort();

beforeAll(async () => {
	for (const id of userIds) {
		await db.insert(user).values({
			id,
			email: `${id}@sandbox.test`,
			emailVerified: true,
			expirationDate: now(),
			createdAt2: now(),
			updatedAt: new Date(),
		} as never);
	}
	await db.insert(organization).values({
		id: orgId,
		name: "Inbox test",
		ownerId,
		createdAt: new Date(),
	});
	for (const [userId, role] of [
		[ownerId, "owner"],
		[adminId, "admin"],
		[memberId, "member"],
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

beforeEach(async () => {
	await db.delete(abhashInbox).where(eq(abhashInbox.organizationId, orgId));
});

afterAll(async () => {
	await db.delete(organization).where(eq(organization.id, orgId));
	await db.delete(user).where(inArray(user.id, userIds));
});

describe("who gets an item", () => {
	it("sends owner items to the owner only", async () => {
		await pushInbox(orgId, { owner: true }, { event: "t-owner", title: "x" });
		expect(await recipients("t-owner")).toEqual([ownerId]);
	});

	it("sends admin items to owners and admins", async () => {
		await pushInbox(orgId, { admins: true }, { event: "t-admins", title: "x" });
		expect(await recipients("t-admins")).toEqual([adminId, ownerId].sort());
	});

	it("leaves members out of projects they can't open", async () => {
		await pushInbox(
			orgId,
			{ projectIds: ["no-such-project"] },
			{ event: "t-project", title: "x" },
		);
		expect(await recipients("t-project")).toEqual([adminId, ownerId].sort());
	});

	it("follows the catalog: routine events stay out, failures go in", async () => {
		expect(await inboxForEvent(orgId, "appDeploy", { title: "Deployed" })).toBe(
			0,
		);
		await inboxForEvent(orgId, "disk-almost-full", {
			title: "Disk 92% on saits-build",
			link: "https://dokploy.example/dashboard/upkeep?server=1",
		});
		const items = await db.query.abhashInbox.findMany({
			where: eq(abhashInbox.organizationId, orgId),
		});
		expect(items).toHaveLength(2);
		expect(items[0]?.severity).toBe("warning");
		expect(items[0]?.link).toBe("/dashboard/upkeep?server=1");
	});
});

describe("reading", () => {
	it("counts unread, marks read, settles by record and clears", async () => {
		await pushInbox(orgId, { userIds: [adminId] }, { event: "a", title: "a" });
		await pushInbox(
			orgId,
			{ userIds: [adminId, ownerId] },
			{ event: "b", title: "b", ref: "req-1" },
		);
		expect((await listInbox(orgId, adminId)).unread).toBe(2);

		const first = (await listInbox(orgId, adminId)).items.find(
			(i) => i.event === "a",
		);
		await markInboxRead(orgId, adminId, [first!.id]);
		expect((await listInbox(orgId, adminId)).unread).toBe(1);

		await settleInboxRef(orgId, "req-1");
		expect((await listInbox(orgId, adminId)).unread).toBe(0);
		expect((await listInbox(orgId, ownerId)).unread).toBe(0);

		await clearInbox(orgId, adminId);
		expect((await listInbox(orgId, adminId)).items).toHaveLength(0);
		expect((await listInbox(orgId, ownerId)).items).toHaveLength(1);
	});
});

describe("DevOps access", () => {
	it("names the area when someone lacks it, so the dashboard can offer the request", async () => {
		const sessionId = nanoid();
		await db.insert(session).values({
			id: sessionId,
			token: nanoid(32),
			userId: adminId,
			createdAt: new Date(),
			updatedAt: new Date(),
			expiresAt: new Date(Date.now() + 3_600_000),
			activeOrganizationId: orgId,
		} as never);
		const error = await assertDevops(
			{ userId: adminId, organizationId: orgId, sessionId, viaKey: false },
			"network",
		).catch((e: { cause?: unknown }) => e);
		expect(devopsAreaOfError((error as { cause?: unknown }).cause)).toBe(
			"network",
		);

		const viaKey = await assertDevops(
			{ userId: adminId, organizationId: orgId, sessionId, viaKey: true },
			"network",
		).catch((e: { cause?: unknown }) => e);
		expect(devopsAreaOfError((viaKey as { cause?: unknown }).cause)).toBe(null);
	});

	it("tells the person once when their access runs out", async () => {
		const row = await grantDevopsAccess({
			organizationId: orgId,
			userId: adminId,
			areas: ["shell"],
			minutes: 30,
			grantedBy: ownerId,
		});
		await db
			.update(abhashDevopsAccess)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(abhashDevopsAccess.id, row.id));
		await expireDevopsAccess();
		await expireDevopsAccess();
		expect(await recipients("devops-access-ended")).toEqual([adminId]);
	});
});

describe("repeats", () => {
	it("keeps one unread copy of an alert that fires again within the hour", async () => {
		const alert = {
			event: "serverThreshold",
			title: "CPU high on saits-build",
		};
		await pushInbox(orgId, { admins: true }, alert);
		await pushInbox(orgId, { admins: true }, alert);
		expect(await recipients("serverThreshold")).toEqual(
			[adminId, ownerId].sort(),
		);
		await markInboxRead(orgId, adminId);
		await pushInbox(orgId, { admins: true }, alert);
		expect(await recipients("serverThreshold")).toEqual(
			[adminId, adminId, ownerId].sort(),
		);
	});
});
