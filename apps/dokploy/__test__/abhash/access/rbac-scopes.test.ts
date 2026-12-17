import { beforeEach, describe, expect, it, vi } from "vitest";
import { binding, chainFor, memberRow } from "./world";

const state = vi.hoisted(() => ({
	member: {} as Record<string, unknown>,
	bindings: [] as unknown[],
	flags: {} as Record<string, boolean>,
	customRoles: {} as Record<string, Record<string, string[]>>,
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
			query: {
				abhashMemberExternal: { findFirst: async () => undefined },
				abhashMemberMeta: { findFirst: async () => undefined },
				member: {
					findFirst: vi.fn(async () => state.member),
					findMany: vi.fn(async () => [state.member]),
				},
				organizationRole: {
					findFirst: vi.fn(async () => undefined),
					// Every custom role in the organization; the name filter is not
					// worth parsing here, so tests define at most one.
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
				environments: { findMany: vi.fn(async () => []) },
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

let ctxCount = 0;
// A fresh session object per call, as each request has, so the per-request
// member cache never carries between assertions.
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

beforeEach(() => {
	state.member = memberRow("member");
	state.bindings = [];
	state.flags = { "rbac.v2": true, "rbac.v2.flags": true };
	state.customRoles = {};
});

describe("resolver across scopes", () => {
	it("an organization grant reaches every service", async () => {
		state.bindings = [binding("developer", "organization", "")];
		for (const s of ["s1", "s3", "s4"]) expect(await deploy(s)).toBe("allow");
	});

	it("a project grant reaches its services and nothing else", async () => {
		state.bindings = [binding("deployer", "project", "p1")];
		expect(await deploy("s1")).toBe("allow");
		expect(await deploy("s3")).toBe("allow");
		expect(await deploy("s4")).toBe("deny");
	});

	it("a project grant without inheritance stops at the project", async () => {
		state.bindings = [
			binding("project-admin", "project", "p1", { inherit: false }),
		];
		expect(
			await outcome(() => permission.checkProjectAccess(ctx(), "delete", "p1")),
		).toBe("allow");
		expect(await deploy("s1")).toBe("deny");
	});

	it("an environment grant covers that environment only", async () => {
		state.bindings = [binding("developer", "environment", "e1")];
		expect(await deploy("s1")).toBe("allow");
		expect(await deploy("s2")).toBe("allow");
		expect(await deploy("s3")).toBe("deny");
		expect(
			await outcome(() =>
				permission.checkEnvironmentAccess(ctx(), "e1", "read"),
			),
		).toBe("allow");
		expect(
			await outcome(() =>
				permission.checkEnvironmentAccess(ctx(), "e2", "read"),
			),
		).toBe("deny");
	});

	it("a service grant covers that service only", async () => {
		state.bindings = [binding("developer", "service", "s2")];
		expect(await deploy("s2")).toBe("allow");
		expect(await deploy("s1")).toBe("deny");
	});

	it("a team grant counts like a direct one", async () => {
		state.bindings = [
			binding("deployer", "project", "p2", {
				subjectType: "team",
				subjectId: "team-1",
			}),
		];
		expect(await deploy("s4")).toBe("allow");
		expect(await deploy("s1")).toBe("deny");
	});

	it("the nearest grant does not cap a wider one: roles add up", async () => {
		state.bindings = [
			binding("viewer", "service", "s1"),
			binding("developer", "project", "p1"),
		];
		expect(
			await outcome(() =>
				permission.checkServicePermissionAndAccess(ctx(), "s1", {
					envVars: ["write"],
				}),
			),
		).toBe("allow");
	});

	it("owners pass everywhere without any grant", async () => {
		state.member = memberRow("owner");
		expect(await deploy("s4")).toBe("allow");
	});
});

describe("permission flags (the bug)", () => {
	it("follow grants once applied", async () => {
		state.bindings = [binding("deployer", "project", "p1")];
		const flags = await permission.resolvePermissions(ctx());
		expect(flags.deployment.create).toBe(true);
		expect(flags.service.read).toBe(true);
		expect(flags.service.create).toBe(false);
		expect(flags.service.delete).toBe(false);
		expect(flags.envVars.read).toBe(false);
		expect(flags.project.create).toBe(false);
	});

	it("say nothing is allowed for a member with no grants", async () => {
		const flags = await permission.resolvePermissions(ctx());
		expect(flags.service.read).toBe(false);
		expect(flags.envVars.read).toBe(false);
	});

	it("include a developer grant's rights the legacy role does not have", async () => {
		state.bindings = [binding("developer", "project", "p1")];
		const flags = await permission.resolvePermissions(ctx());
		expect(flags.service.create).toBe(true);
		expect(flags.environment.create).toBe(true);
	});

	it("still come from the legacy role until the owner applies the fix", async () => {
		state.flags = { "rbac.v2": true };
		state.bindings = [binding("deployer", "project", "p1")];
		const flags = await permission.resolvePermissions(ctx());
		// The legacy member role: what the bug showed a Deployer.
		expect(flags.envVars.read).toBe(true);
		expect(flags.service.create).toBe(false);
	});

	it("allow creating a project when the organization role grants it", async () => {
		state.customRoles = {
			"member-projects": { project: ["create"], service: ["read"] },
		};
		state.member = memberRow("member-projects");
		state.bindings = [binding("project-admin", "project", "p1")];
		const flags = await permission.resolvePermissions(ctx());
		expect(flags.project.create).toBe(true);
		expect(
			await outcome(() => permission.checkProjectAccess(ctx(), "create")),
		).toBe("allow");
	});

	it("deny creating a project to a plain member, as the server does", async () => {
		state.bindings = [binding("project-admin", "project", "p1")];
		const flags = await permission.resolvePermissions(ctx());
		expect(flags.project.create).toBe(false);
		expect(
			await outcome(() => permission.checkProjectAccess(ctx(), "create")),
		).toBe("deny");
	});

	it("keep organization-level rights on the organization role", async () => {
		state.member = memberRow("member", { canAccessToDocker: true });
		state.bindings = [binding("project-admin", "project", "p1")];
		const flags = await permission.resolvePermissions(ctx());
		expect(flags.docker.read).toBe(true);
		expect(flags.member.create).toBe(false);
	});
});

describe("a custom role named like a built-in", () => {
	// Organizations made custom roles called "deployer" before the built-in
	// Deployer existed. Theirs must keep meaning what it meant.
	const theirs = {
		service: ["read"],
		deployment: ["read", "create"],
		environment: ["read"],
		logs: ["read"],
	};

	it("is what a member with that organization role gets, as under legacy", async () => {
		state.customRoles = { deployer: theirs };
		state.member = memberRow("deployer", { accessedProjects: ["p1"] });
		state.bindings = [binding("@org", "project", "p1", { inherit: false })];
		const check = (perm: Record<string, string[]>) =>
			outcome(() => permission.checkPermission(ctx(), perm as never));
		// The built-in Deployer has server:read; their role does not.
		expect(await check({ server: ["read"] })).toBe("deny");
		expect(await check({ deployment: ["create"] })).toBe("allow");
		state.flags = {};
		expect(await check({ server: ["read"] })).toBe("deny");
	});

	it("wins over the built-in in a grant too", async () => {
		state.customRoles = { deployer: { service: ["read"] } };
		state.bindings = [binding("deployer", "project", "p1")];
		expect(await deploy("s1")).toBe("deny");
	});

	it("a deleted custom organization role grants nothing, not the built-in", async () => {
		state.member = memberRow("deployer");
		state.bindings = [binding("@org", "project", "p1")];
		expect(await deploy("s1")).toBe("deny");
	});
});
