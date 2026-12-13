import {
	assertGrantChangeAllowed,
	assertMemberPermissionsEditable,
	assertTeamChangeAllowed,
	OWN_ACCESS_FIXED,
	OWNER_ACCESS_FIXED,
} from "@dokploy/server/services/abhash/owner-guard";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	binding: null as Record<string, unknown> | null,
	teamMembers: [] as { userId: string }[],
	deleted: 0,
	inserted: 0,
}));

const OWNER = "owner-1";
const ADMIN = "admin-1";
const DEV = "dev-1";

vi.mock("@dokploy/server", () => {
	const fns = new Map<string, unknown>();
	return new Proxy(
		{},
		{
			has: (_, key) => typeof key === "string" && key !== "then",
			get: (_, key) => {
				if (typeof key !== "string" || key === "then") return undefined;
				if (key === "IS_CLOUD") return false;
				if (!fns.has(key))
					fns.set(
						key,
						vi.fn(async () => undefined),
					);
				return fns.get(key);
			},
		},
	);
});

vi.mock("@dokploy/server/db", () => {
	const params = (where: SQL | undefined) =>
		where ? (new PgDialect().sqlToQuery(where).params as unknown[]) : [];
	const chain = (value: unknown[], onRun?: () => void) => {
		const run = Promise.resolve().then(() => {
			onRun?.();
			return value;
		});
		const self = Object.assign(run, {} as Record<string, () => typeof run>);
		for (const step of [
			"where",
			"values",
			"set",
			"from",
			"innerJoin",
			"onConflictDoNothing",
			"onConflictDoUpdate",
			"returning",
		]) {
			self[step] = () => self;
		}
		return self;
	};
	const db = {
		insert: () =>
			chain([{ id: "new-binding" }], () => {
				state.inserted += 1;
			}),
		delete: () =>
			chain(state.binding ? [state.binding] : [], () => {
				state.deleted += 1;
			}),
		update: () => chain([]),
		select: () => chain([]),
		selectDistinct: () => chain([]),
		transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
		query: {
			member: {
				findFirst: vi.fn(async () => ({
					id: "m-x",
					userId: DEV,
					role: "member",
					accessedProjects: ["p1"],
				})),
				findMany: vi.fn(async ({ where }: { where?: SQL }) => {
					const p = params(where);
					if (p.includes("owner")) return [{ userId: OWNER }];
					// Every id asked about belongs to the organization.
					return p
						.filter((v) => typeof v === "string" && v !== "org-1")
						.map((userId) => ({ userId }));
				}),
			},
			organization: {
				findFirst: vi.fn(async () => ({ ownerId: OWNER })),
			},
			abhashRoleBinding: {
				findFirst: vi.fn(async () => state.binding ?? undefined),
			},
			abhashTeam: {
				findFirst: vi.fn(async () => ({
					id: "team-1",
					name: "Ops",
					organizationId: "org-1",
				})),
			},
			abhashTeamMember: {
				findMany: vi.fn(async () => state.teamMembers),
			},
			abhashAgent: { findFirst: vi.fn(async () => undefined) },
			abhashMemberExternal: { findFirst: vi.fn(async () => undefined) },
		},
	};
	return { db };
});

vi.mock("@dokploy/server/services/abhash/flags", () => ({
	isFlagEnabled: async () => true,
	getSetting: async (_key: string, fallback: unknown) => fallback,
	setSetting: async () => undefined,
}));
vi.mock("@dokploy/server/services/abhash/rbac/validate", () => ({
	assertBindingRole: async () => undefined,
	assertScopeInOrg: async () => undefined,
}));
vi.mock(
	"@dokploy/server/services/abhash/notifications/security-events",
	() => ({ notifyRoleChanged: async () => undefined }),
);
vi.mock("@dokploy/server/lib/auth", () => ({ validateRequest: vi.fn() }));
vi.mock("@/server/api/utils/audit", () => ({
	audit: vi.fn(async () => undefined),
}));

const { abhashAccessRouter } = await import(
	"@/server/api/routers/abhash/access"
);

const as = (userId: string, role: "owner" | "admin") =>
	abhashAccessRouter.createCaller({
		session: { activeOrganizationId: "org-1", id: `s-${userId}` },
		user: { id: userId, email: `${userId}@example.test`, role },
	} as never);

const grantOf = (subjectId: string, subjectType = "user") => ({
	id: "b-1",
	organizationId: "org-1",
	subjectType,
	subjectId,
	role: "@org",
	scopeType: "project",
	scopeId: "p1",
	inherit: false,
	source: "legacy",
});

beforeEach(() => {
	state.binding = null;
	state.teamMembers = [];
	state.deleted = 0;
	state.inserted = 0;
});

describe("owner guard rules", () => {
	const owners = new Set([OWNER]);

	it("fixes the owner's grants for everyone, the owner included", () => {
		for (const actor of [OWNER, ADMIN]) {
			expect(() =>
				assertGrantChangeAllowed(
					{ subjectType: "user", subjectId: OWNER },
					actor,
					owners,
				),
			).toThrow(OWNER_ACCESS_FIXED);
		}
	});

	it("refuses changes to your own grants", () => {
		expect(() =>
			assertGrantChangeAllowed(
				{ subjectType: "user", subjectId: ADMIN },
				ADMIN,
				owners,
			),
		).toThrow(OWN_ACCESS_FIXED);
	});

	it("leaves other people's and teams' grants editable", () => {
		expect(() =>
			assertGrantChangeAllowed(
				{ subjectType: "user", subjectId: DEV },
				ADMIN,
				owners,
			),
		).not.toThrow();
		expect(() =>
			assertGrantChangeAllowed(
				{ subjectType: "team", subjectId: OWNER },
				ADMIN,
				owners,
			),
		).not.toThrow();
	});

	it("never takes the owner or the editor out of a team, but adds them", () => {
		expect(() =>
			assertTeamChangeAllowed([OWNER, DEV], [DEV], ADMIN, owners),
		).toThrow(/owner/);
		expect(() =>
			assertTeamChangeAllowed([ADMIN, DEV], [DEV], ADMIN, owners),
		).toThrow(/yourself/);
		expect(() =>
			assertTeamChangeAllowed([DEV], [DEV, OWNER, ADMIN], ADMIN, owners),
		).not.toThrow();
		expect(() =>
			assertTeamChangeAllowed([OWNER, DEV], [OWNER], ADMIN, owners),
		).not.toThrow();
	});

	it("keeps the legacy permission editor off the owner and yourself", () => {
		expect(() =>
			assertMemberPermissionsEditable(
				{ userId: OWNER, role: "owner" },
				ADMIN,
				owners,
			),
		).toThrow(OWNER_ACCESS_FIXED);
		expect(() =>
			assertMemberPermissionsEditable(
				{ userId: DEV, role: "member" },
				DEV,
				owners,
			),
		).toThrow(OWN_ACCESS_FIXED);
		expect(() =>
			assertMemberPermissionsEditable(
				{ userId: DEV, role: "member" },
				ADMIN,
				owners,
			),
		).not.toThrow();
	});
});

describe("access router", () => {
	it("refuses removing the owner's grant, even for the owner", async () => {
		state.binding = grantOf(OWNER);
		for (const caller of [as(OWNER, "owner"), as(ADMIN, "admin")]) {
			await expect(
				caller.bindings.remove({ bindingId: "b-1" }),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
		}
		expect(state.deleted).toBe(0);
	});

	it("refuses removing your own grant", async () => {
		state.binding = grantOf(ADMIN);
		await expect(
			as(ADMIN, "admin").bindings.remove({ bindingId: "b-1" }),
		).rejects.toMatchObject({ code: "FORBIDDEN", message: OWN_ACCESS_FIXED });
		expect(state.deleted).toBe(0);
	});

	it("still removes another member's grant", async () => {
		state.binding = grantOf(DEV);
		await expect(
			as(ADMIN, "admin").bindings.remove({ bindingId: "b-1" }),
		).resolves.toBe(true);
		expect(state.deleted).toBe(1);
	});

	it("refuses a new grant for the owner, which could only ever narrow", async () => {
		await expect(
			as(ADMIN, "admin").bindings.create({
				subjectType: "user",
				subjectId: OWNER,
				role: "viewer",
				scopeType: "project",
				scopeId: "p1",
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(state.inserted).toBe(0);
	});

	it("refuses dropping the owner from a team", async () => {
		state.teamMembers = [{ userId: OWNER }, { userId: DEV }];
		await expect(
			as(ADMIN, "admin").teams.setMembers({
				teamId: "team-1",
				userIds: [DEV],
			}),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
	});

	it("refuses suspending or removing the owner", async () => {
		const owner = {
			userId: OWNER,
			role: "owner",
			id: "m-owner",
			user: { id: OWNER, banned: false },
		};
		const { db } = await import("@dokploy/server/db");
		vi.mocked(db.query.member.findFirst).mockResolvedValue(owner as never);
		await expect(
			as(ADMIN, "admin").members.suspend({ userId: OWNER }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		await expect(
			as(ADMIN, "admin").members.remove({ memberId: "m-owner" }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
	});
});
