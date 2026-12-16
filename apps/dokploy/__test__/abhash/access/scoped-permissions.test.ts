import { beforeEach, describe, expect, it, vi } from "vitest";
import { binding, chainFor, memberRow, TOPOLOGY } from "./world";

const state = vi.hoisted(() => ({
	member: {} as Record<string, unknown>,
	bindings: [] as unknown[],
	flags: {} as Record<string, boolean>,
	customRoles: {} as Record<string, Record<string, string[]>>,
	targetProject: "p1",
	selected: [] as Record<string, unknown>[],
}));

vi.mock("@dokploy/server/db", () => {
	const rows = () =>
		Object.assign(Promise.resolve([{ organizationId: "org-1" }]), {
			from: () => rows(),
			innerJoin: () => rows(),
			where: () => rows(),
			orderBy: () => rows(),
		});
	return {
		db: {
			execute: async () => [],
			select: (columns?: Record<string, unknown>) => {
				if (columns) state.selected.push(columns);
				return rows();
			},
			query: {
				abhashMemberExternal: { findFirst: async () => undefined },
				abhashMemberMeta: { findFirst: async () => undefined },
				member: {
					findFirst: vi.fn(async () => state.member),
					findMany: vi.fn(async () => [state.member]),
				},
				organizationRole: {
					findFirst: vi.fn(async () => undefined),
					findMany: vi.fn(async () =>
						Object.entries(state.customRoles).map(([role, permission]) => ({
							role,
							permission: JSON.stringify(permission),
						})),
					),
				},
				projects: {
					findFirst: vi.fn(async () => ({ organizationId: "org-1" })),
					findMany: vi.fn(async () => []),
				},
				environments: {
					findFirst: vi.fn(async () => ({ projectId: state.targetProject })),
					findMany: vi.fn(async () => []),
				},
				server: { findMany: vi.fn(async () => []) },
				gitProvider: { findMany: vi.fn(async () => []) },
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
		bindingsFor: async () => state.bindings,
		ancestry: async (ref: Parameters<typeof chainFor>[0]) => chainFor(ref),
	}),
);

const permission = await import("@dokploy/server/services/permission");
const serviceScope = await import(
	"@dokploy/server/services/abhash/service-scope"
);

let ctxCount = 0;
const ctx = () => ({
	user: { id: "user-1" },
	session: { activeOrganizationId: "org-1", n: ++ctxCount },
	abhashRedact: { secrets: false },
});

const flagsFor = (
	scope: Parameters<typeof permission.resolveScopedPermissions>[1],
) => permission.resolveScopedPermissions(ctx(), scope);

const outcome = async (fn: () => Promise<unknown>) => {
	try {
		await fn();
		return "allow";
	} catch {
		return "deny";
	}
};

beforeEach(() => {
	state.member = memberRow("member");
	state.bindings = [];
	state.flags = { "rbac.v2": true, "rbac.v2.flags": true };
	state.customRoles = {};
	state.targetProject = "p1";
	state.selected = [];
});

describe("scoped permissions", () => {
	it("gives each project the rights granted there", async () => {
		state.bindings = [
			binding("viewer", "project", "p1"),
			binding("developer", "project", "p2"),
		];
		const p1 = await flagsFor({ projectId: "p1" });
		const p2 = await flagsFor({ projectId: "p2" });
		expect(p1.service!.read).toBe(true);
		expect(p1.service!.create).toBe(false);
		expect(p1.deployment!.create).toBe(false);
		expect(p2.service!.create).toBe(true);
		expect(p2.deployment!.create).toBe(true);
		expect(p2.envVars!.write).toBe(true);

		const s1 = await flagsFor({ serviceId: "s1" });
		const s4 = await flagsFor({ serviceId: "s4" });
		expect(s1.service!.create).toBe(false);
		expect(s1.backup!.create).toBe(false);
		expect(s4.service!.create).toBe(true);
		expect(s4.backup!.create).toBe(true);
	});

	it("agrees with the server check for the same service", async () => {
		state.bindings = [
			binding("viewer", "project", "p1"),
			binding("developer", "project", "p2"),
		];
		for (const serviceId of ["s1", "s4"]) {
			const flags = await flagsFor({ serviceId });
			const server = await outcome(() =>
				permission.checkServicePermissionAndAccess(ctx(), serviceId, {
					deployment: ["create"],
				}),
			);
			expect(flags.deployment!.create).toBe(server === "allow");
		}
	});

	it("the most specific id wins", async () => {
		state.bindings = [binding("developer", "environment", "e3")];
		const flags = await flagsFor({
			projectId: "p1",
			environmentId: "e1",
			serviceId: "s4",
		});
		expect(flags.service!.create).toBe(true);
	});

	it("has no scoped rights where nothing is granted", async () => {
		state.bindings = [binding("developer", "project", "p2")];
		const flags = await flagsFor({ serviceId: "s1" });
		expect(flags.service!.read).toBe(false);
		expect(flags.deployment!.read).toBe(false);
		expect(flags.envVars!.read).toBe(false);
	});

	it("stops at a grant that does not inherit", async () => {
		state.bindings = [
			binding("developer", "project", "p1", { inherit: false }),
		];
		expect((await flagsFor({ projectId: "p1" })).service!.create).toBe(true);
		expect((await flagsFor({ serviceId: "s1" })).service!.create).toBe(false);
	});

	it("counts a team grant", async () => {
		state.bindings = [
			binding("deployer", "environment", "e1", {
				subjectType: "team",
				subjectId: "team-1",
			}),
		];
		const s1 = await flagsFor({ serviceId: "s1" });
		expect(s1.deployment!.create).toBe(true);
		expect(s1.service!.create).toBe(false);
		expect((await flagsFor({ serviceId: "s3" })).deployment!.create).toBe(
			false,
		);
	});

	it("uses a custom role's own rights", async () => {
		state.customRoles = {
			releaser: { service: ["read"], deployment: ["read", "create"] },
		};
		state.bindings = [binding("releaser", "project", "p1")];
		const flags = await flagsFor({ serviceId: "s1" });
		expect(flags.deployment!.create).toBe(true);
		expect(flags.service!.create).toBe(false);
		expect(flags.envVars!.read).toBe(false);
	});

	it("keeps organization-level rights from the organization role", async () => {
		state.bindings = [binding("developer", "project", "p1")];
		const scoped = await flagsFor({ serviceId: "s1" });
		const org = await permission.resolvePermissions(ctx());
		expect(scoped.destination).toEqual(org.destination);
		expect(scoped.server).toEqual(org.server);
	});

	it("leaves owners and admins with their organization-wide flags", async () => {
		for (const role of ["owner", "admin"]) {
			state.member = memberRow(role);
			const scoped = await flagsFor({ serviceId: "s4" });
			expect(scoped).toEqual(await permission.resolvePermissions(ctx()));
			expect(scoped.service!.delete).toBe(true);
		}
	});

	it("follows the legacy access lists when the new flags are off", async () => {
		state.flags = {};
		state.member = memberRow("member", {
			accessedProjects: ["p1"],
			accessedEnvironments: ["e1"],
			accessedServices: ["s1"],
			canCreateServices: true,
		});
		expect((await flagsFor({ serviceId: "s1" })).service!.read).toBe(true);
		expect((await flagsFor({ serviceId: "s4" })).service!.read).toBe(false);
		expect((await flagsFor({ projectId: "p1" })).service!.create).toBe(true);
		expect((await flagsFor({ projectId: "p2" })).service!.create).toBe(false);
	});

	it("without a scope is the organization-wide answer", async () => {
		state.bindings = [binding("developer", "project", "p2")];
		expect(await flagsFor({})).toEqual(
			await permission.resolvePermissions(ctx()),
		);
	});
});

describe("moving a service", () => {
	it("needs service:create on the target project", async () => {
		state.bindings = [
			binding("viewer", "project", "p1"),
			binding("developer", "project", "p2"),
		];
		state.targetProject = "p1";
		expect(
			await outcome(() => serviceScope.assertCanCreateServiceIn(ctx(), "e1")),
		).toBe("deny");
		state.targetProject = TOPOLOGY.environments.e3!;
		expect(
			await outcome(() => serviceScope.assertCanCreateServiceIn(ctx(), "e3")),
		).toBe("allow");
	});

	it("a deployer can see the target but not move into it", async () => {
		state.bindings = [binding("deployer", "project", "p1")];
		expect(
			await outcome(() =>
				permission.checkEnvironmentAccess(ctx(), "e1", "read"),
			),
		).toBe("allow");
		expect(
			await outcome(() => serviceScope.assertCanCreateServiceIn(ctx(), "e1")),
		).toBe("deny");
	});
});

describe("picker lists", () => {
	it("lists destination names to someone who can back up the service", async () => {
		state.bindings = [binding("developer", "project", "p1")];
		expect((await permission.resolvePermissions(ctx())).destination!.read).toBe(
			false,
		);
		await serviceScope.destinationsForService(ctx(), "s1", "backup");
		expect(Object.keys(state.selected.at(-1)!).sort()).toEqual([
			"destinationId",
			"encryptionEnabled",
			"name",
		]);
		await serviceScope.destinationsForService(ctx(), "s1", "volumeBackup");
	});

	it("refuses destinations to someone who can't back up the service", async () => {
		state.bindings = [
			binding("viewer", "project", "p1"),
			binding("developer", "project", "p2"),
		];
		expect(
			await outcome(() =>
				serviceScope.destinationsForService(ctx(), "s1", "backup"),
			),
		).toBe("deny");
		expect(
			await outcome(() =>
				serviceScope.destinationsForService(ctx(), "s4", "backup"),
			),
		).toBe("allow");
	});

	it("lists registry names only to someone who can configure the service", async () => {
		state.bindings = [
			binding("deployer", "project", "p1"),
			binding("developer", "project", "p2"),
		];
		expect(
			await outcome(() => serviceScope.registriesForService(ctx(), "s1")),
		).toBe("deny");
		await serviceScope.registriesForService(ctx(), "s4");
		expect(Object.keys(state.selected.at(-1)!).sort()).toEqual([
			"registryId",
			"registryName",
		]);
	});
});
