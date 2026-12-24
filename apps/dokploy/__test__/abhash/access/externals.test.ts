import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { binding, chainFor, memberRow } from "./world";

type ExternalRow = {
	memberId: string;
	userId: string;
	organizationId: string;
	expiresAt: Date | null;
	sponsorUserId: string | null;
	note: string | null;
	reminded: boolean;
	endedAt: Date | null;
	createdBy: string | null;
	createdAt: Date;
};

const state = vi.hoisted(() => ({
	member: {} as Record<string, unknown>,
	memberships: [] as { id: string; role: string }[],
	bindings: [] as unknown[],
	external: undefined as undefined | Record<string, unknown>,
	externals: [] as ExternalRow[],
	updates: [] as Record<string, unknown>[],
	suspended: [] as { userId: string; reason?: string }[],
	notified: [] as { title: string; event: string }[],
}));

vi.mock("@dokploy/server/db", () => {
	const rows = () =>
		Object.assign(Promise.resolve([{ organizationId: "org-1" }]), {
			from: () => rows(),
			innerJoin: () => rows(),
			where: () => rows(),
		});
	return {
		db: {
			execute: async () => [],
			select: () => rows(),
			update: () => ({
				set: (values: Record<string, unknown>) => ({
					where: async () => {
						state.updates.push(values);
					},
				}),
			}),
			query: {
				member: {
					findFirst: vi.fn(async () => state.member),
					findMany: vi.fn(async (args?: { with?: unknown }) =>
						args?.with
							? [
									{ role: "owner", user: { email: "owner@example.com" } },
									{ role: "admin", user: { email: "admin@example.com" } },
									{ role: "member", user: { email: "dev@example.com" } },
								]
							: state.memberships,
					),
				},
				abhashMemberExternal: {
					findFirst: vi.fn(async () => state.external),
					findMany: vi.fn(async () => state.externals),
				},
				user: {
					findMany: vi.fn(async () => [
						{ id: "u-ext", email: "c@contractor.dev" },
						{ id: "u-sponsor", email: "sponsor@example.com" },
					]),
				},
				notifications: { findFirst: vi.fn(async () => undefined) },
				organizationRole: {
					findFirst: vi.fn(async () => undefined),
					findMany: vi.fn(async () => []),
				},
				projects: {
					findFirst: vi.fn(async () => ({ organizationId: "org-1" })),
					findMany: vi.fn(async () => [
						{ projectId: "p1" },
						{ projectId: "p2" },
					]),
				},
				environments: { findMany: vi.fn(async () => []) },
				server: { findMany: vi.fn(async () => []) },
				gitProvider: { findMany: vi.fn(async () => []) },
			},
		},
	};
});

vi.mock("@dokploy/server/services/abhash/flags", () => ({
	isFlagEnabled: async (flag: string) => flag.startsWith("rbac.v2"),
	getSetting: async (_key: string, fallback: unknown) => fallback,
	setSetting: async () => undefined,
}));

vi.mock(
	"@dokploy/server/services/abhash/rbac/scope",
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		bindingsFor: async () => state.bindings,
		ancestry: async (ref: Parameters<typeof chainFor>[0]) => chainFor(ref),
	}),
);

vi.mock("@dokploy/server/services/abhash/suspension", () => ({
	suspendUser: vi.fn(async (input: { userId: string; reason?: string }) => {
		state.suspended.push(input);
	}),
}));

vi.mock("@dokploy/server/services/abhash/notify", () => ({
	sendFactsNotification: vi.fn(
		async (_org: string, message: { title: string; event: string }) => {
			state.notified.push({ title: message.title, event: message.event });
			return 1;
		},
	),
}));

vi.mock("@dokploy/server/services/admin", () => ({
	getDokployUrl: async () => "https://dokploy.example.com",
}));

vi.mock("@dokploy/server/utils/notifications/utils", () => ({
	sendEmailNotification: vi.fn(async () => undefined),
}));

const permission = await import("@dokploy/server/services/permission");
const { asExternal } = await import(
	"@dokploy/server/services/abhash/rbac/resolver"
);
const { clampExternalBindings } = await import(
	"@dokploy/server/services/abhash/access-rules/clamp"
);
const externals = await import(
	"@dokploy/server/services/abhash/access-rules/externals"
);

let ctxCount = 0;
const ctx = () => ({
	user: { id: "user-1" },
	session: { activeOrganizationId: "org-1", n: ++ctxCount },
	abhashRedact: { secrets: false },
});

const outcome = async (fn: () => Promise<unknown>) => {
	try {
		await fn();
		return "allow";
	} catch {
		return "deny";
	}
};

const deploy = (serviceId: string) =>
	outcome(() =>
		permission.checkServicePermissionAndAccess(ctx(), serviceId, {
			deployment: ["create"],
		}),
	);

const now = new Date("2026-12-13T12:00:00Z");
const days = (n: number) => new Date(now.getTime() + n * 86_400_000);

const externalRow = (patch: Partial<ExternalRow> = {}): ExternalRow => ({
	memberId: "m-ext",
	userId: "u-ext",
	organizationId: "org-1",
	expiresAt: days(10),
	sponsorUserId: "u-sponsor",
	note: null,
	reminded: false,
	endedAt: null,
	createdBy: "u-admin",
	createdAt: days(-30),
	...patch,
});

beforeEach(() => {
	// The end dates below are relative to this day, not to the real one.
	vi.useFakeTimers({ now, toFake: ["Date"] });
	state.member = memberRow("member");
	state.memberships = [{ id: "m-ext", role: "member" }];
	state.bindings = [];
	state.external = undefined;
	state.externals = [];
	state.updates = [];
	state.suspended = [];
	state.notified = [];
});

afterEach(() => {
	vi.useRealTimers();
});

describe("external clamp", () => {
	it("drops organization-wide bindings and keeps project ones", () => {
		const kept = clampExternalBindings([
			binding("developer", "organization", ""),
			binding("deployer", "project", "p1"),
			binding("viewer", "environment", "e3", { subjectType: "team" }),
		]);
		expect(kept.map((b) => b.scopeType)).toEqual(["project", "environment"]);
	});

	it("treats an external admin as a plain member", () => {
		expect(
			asExternal({ role: "admin" }, { expiresAt: days(5), endedAt: null }, now),
		).toEqual({ role: "member", external: true });
		expect(asExternal({ role: "deployer-plus" }, null, now)).toEqual({
			role: "deployer-plus",
			external: false,
		});
	});

	it("shuts an external out once the end date passes", () => {
		expect(() =>
			asExternal(
				{ role: "member" },
				{ expiresAt: days(-1), endedAt: null },
				now,
			),
		).toThrow("Your access to this organization has ended");
	});

	it("limits an external to granted projects even with an organization grant", async () => {
		state.bindings = [
			binding("developer", "organization", ""),
			binding("deployer", "project", "p1"),
		];
		expect(await deploy("s4")).toBe("allow");
		state.external = { expiresAt: days(10), endedAt: null };
		expect(await deploy("s1")).toBe("allow");
		expect(await deploy("s4")).toBe("deny");
	});

	it("doesn't give an external admin the run of the organization", async () => {
		state.member = memberRow("admin");
		state.bindings = [binding("deployer", "project", "p1")];
		expect(await deploy("s4")).toBe("allow");
		state.external = { expiresAt: null, endedAt: null };
		expect(await deploy("s1")).toBe("allow");
		expect(await deploy("s4")).toBe("deny");
		const member = await permission.findMemberByUserId("user-1", "org-1");
		expect(member.role).toBe("member");
		expect(member.accessedProjects).toEqual(["p1"]);
	});

	it("denies everything after the end date", async () => {
		state.bindings = [binding("deployer", "project", "p1")];
		state.external = { expiresAt: days(-1), endedAt: null };
		expect(await deploy("s1")).toBe("deny");
	});
});

describe("external end dates", () => {
	it("sorts rows into reminders and endings", () => {
		const { remind, end } = externals.dueExternals(
			[
				externalRow({ memberId: "far", expiresAt: days(10) }),
				externalRow({ memberId: "soon", expiresAt: days(2) }),
				externalRow({ memberId: "told", expiresAt: days(2), reminded: true }),
				externalRow({ memberId: "past", expiresAt: days(-1) }),
				externalRow({
					memberId: "done",
					expiresAt: days(-5),
					endedAt: days(-5),
				}),
				externalRow({ memberId: "open", expiresAt: null }),
			],
			now,
		);
		expect(remind.map((r) => r.memberId)).toEqual(["soon"]);
		expect(end.map((r) => r.memberId)).toEqual(["past"]);
	});

	it("extends from the later of today and the current end date", () => {
		expect(externals.extendedUntil(days(10), now)).toEqual(days(40));
		expect(externals.extendedUntil(days(-3), now)).toEqual(days(30));
		expect(externals.extendedUntil(null, now)).toEqual(days(30));
	});

	it("reminds once three days ahead", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(now);
		state.externals = [externalRow({ expiresAt: days(2) })];
		expect(await externals.runExternalExpiry()).toEqual({
			reminded: 1,
			ended: 0,
		});
		expect(state.updates).toEqual([{ reminded: true }]);
		expect(state.notified).toEqual([
			{
				title: "c@contractor.dev's access ends on 2026-12-15",
				event: "external-access-ending",
			},
		]);
		expect(state.suspended).toEqual([]);
	});

	it("suspends at the end date and records why", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(now);
		state.externals = [externalRow({ expiresAt: days(-0.5) })];
		expect(await externals.runExternalExpiry()).toEqual({
			reminded: 0,
			ended: 1,
		});
		expect(state.updates).toEqual([{ endedAt: now }]);
		expect(state.suspended).toEqual([
			expect.objectContaining({
				userId: "u-ext",
				actorId: null,
				reason: "External access ended on 2026-12-13",
			}),
		]);
		expect(state.notified[0]?.title).toBe(
			"c@contractor.dev's access ended and they were suspended",
		);
	});

	it("only cuts this organization for someone who is a regular member elsewhere", async () => {
		state.memberships = [
			{ id: "m-ext", role: "member" },
			{ id: "m-other-org", role: "member" },
		];
		state.externals = [externalRow({ expiresAt: days(-1) })];
		expect((await externals.runExternalExpiry(now)).ended).toBe(1);
		expect(state.updates).toEqual([{ endedAt: now }]);
		expect(state.suspended).toEqual([]);
	});

	it("never suspends an owner", async () => {
		state.memberships = [{ id: "m-ext", role: "owner" }];
		state.externals = [externalRow({ expiresAt: days(-1) })];
		expect((await externals.runExternalExpiry(now)).ended).toBe(0);
		expect(state.suspended).toEqual([]);
	});
});
