import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chainFor } from "./world";

const state = vi.hoisted(() => ({
	flags: {} as Record<string, boolean>,
	settings: new Map<string, unknown>(),
	inserted: [] as Record<string, unknown>[],
	projectOrg: { p1: "org-1", p2: "org-1", p9: "org-2" } as Record<
		string,
		string
	>,
}));

vi.mock("@dokploy/server/db", () => {
	const chain = (onValues?: (v: Record<string, unknown>) => void) => {
		let values: Record<string, unknown> = {};
		const self = {
			values: (v: Record<string, unknown>) => {
				values = v;
				onValues?.(v);
				return self;
			},
			onConflictDoNothing: () => self,
			onConflictDoUpdate: () => self,
			returning: async () => [{ id: `b-${state.inserted.length}` }],
			where: async () => undefined,
			// biome-ignore lint/suspicious/noThenProperty: awaited like a query builder
			then: (resolve: (v: unknown) => void) => resolve(values),
		};
		return self;
	};
	return {
		db: {
			insert: () =>
				chain((v) => {
					if ("key" in v) state.settings.set(v.key as string, v.value);
					else state.inserted.push(v);
				}),
			delete: () => ({
				where: async () => {
					state.settings.clear();
				},
			}),
			query: {
				abhashSettings: {
					findMany: vi.fn(async () =>
						[...state.settings].map(([key, value]) => ({ key, value })),
					),
				},
				projects: {
					findFirst: vi.fn(async ({ where }: { where: SQL }) => {
						const [id] = new PgDialect().sqlToQuery(where).params as string[];
						const organizationId = id ? state.projectOrg[id] : undefined;
						return organizationId ? { organizationId } : undefined;
					}),
				},
				organizationRole: {
					findFirst: vi.fn(async () => undefined),
				},
			},
		},
	};
});

vi.mock("@dokploy/server/services/abhash/flags", () => ({
	isFlagEnabled: async (flag: string) => !!state.flags[flag],
	getSetting: async (_key: string, fallback: unknown) => fallback,
	setSetting: async () => undefined,
}));

vi.mock(
	"@dokploy/server/services/abhash/rbac/scope",
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		ancestry: async (ref: Parameters<typeof chainFor>[0]) => chainFor(ref),
	}),
);

const grants = await import("@dokploy/server/services/abhash/invite-grants");

beforeEach(() => {
	state.flags = { "rbac.v2": true };
	state.settings.clear();
	state.inserted = [];
});

describe("invitations that carry access", () => {
	it("are refused while per-project access is off", async () => {
		state.flags = {};
		await expect(
			grants.validateInviteGrants("org-1", {
				role: "deployer",
				scopes: [{ type: "project", id: "p1" }],
			}),
		).rejects.toThrow(/per-project access/);
	});

	it("are refused for an unknown role", async () => {
		await expect(
			grants.validateInviteGrants("org-1", {
				role: "superuser",
				scopes: [{ type: "project", id: "p1" }],
			}),
		).rejects.toThrow(/Unknown role/);
	});

	it("are refused for another organization's project", async () => {
		await expect(
			grants.validateInviteGrants("org-1", {
				role: "deployer",
				scopes: [{ type: "project", id: "p9" }],
			}),
		).rejects.toThrow(/not found/);
	});

	it("become role bindings for the new member on acceptance", async () => {
		await grants.validateInviteGrants("org-1", {
			role: "deployer",
			scopes: [
				{ type: "project", id: "p1" },
				{ type: "environment", id: "e3" },
			],
		});
		await grants.saveInviteGrants(
			"inv-1",
			{
				role: "deployer",
				scopes: [
					{ type: "project", id: "p1" },
					{ type: "environment", id: "e3" },
				],
			},
			"admin-1",
		);
		const listed = await grants.inviteGrantsFor(["inv-1"]);
		expect(listed.get("inv-1")?.role).toBe("deployer");

		const applied = await grants.applyInviteGrants({
			invitationId: "inv-1",
			organizationId: "org-1",
			userId: "new-user",
			inviterId: "admin-1",
		});
		expect(applied).toBe(2);
		expect(state.inserted).toEqual([
			expect.objectContaining({
				subjectType: "user",
				subjectId: "new-user",
				role: "deployer",
				scopeType: "project",
				scopeId: "p1",
				inherit: true,
				createdBy: "admin-1",
			}),
			expect.objectContaining({ scopeType: "environment", scopeId: "e3" }),
		]);
		// Used once: nothing is left to apply a second time.
		expect(state.settings.size).toBe(0);
	});

	it("skip a scope deleted since the invitation was sent", async () => {
		await grants.saveInviteGrants(
			"inv-2",
			{
				role: "viewer",
				scopes: [
					{ type: "project", id: "p2" },
					{ type: "environment", id: "gone" },
				],
			},
			"admin-1",
		);
		const applied = await grants.applyInviteGrants({
			invitationId: "inv-2",
			organizationId: "org-1",
			userId: "new-user",
		});
		expect(applied).toBe(1);
		expect(state.inserted).toHaveLength(1);
	});

	it("do nothing for an invitation without access", async () => {
		expect(
			await grants.applyInviteGrants({
				invitationId: "plain",
				organizationId: "org-1",
				userId: "new-user",
			}),
		).toBe(0);
		expect(state.inserted).toEqual([]);
	});
});
