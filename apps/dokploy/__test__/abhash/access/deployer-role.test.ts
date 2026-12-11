import { beforeEach, describe, expect, it, vi } from "vitest";
import { binding, chainFor, memberRow } from "./world";

const state = vi.hoisted(() => ({
	member: {} as Record<string, unknown>,
	bindings: [] as unknown[],
	flags: {} as Record<string, boolean>,
	calls: [] as string[],
}));

// What the service layer hands back for any lookup: an application in p1/e1.
const SERVICE = vi.hoisted(() => ({
	applicationId: "s1",
	appName: "web",
	name: "web",
	serverId: null,
	sourceType: "docker",
	env: "DATABASE_URL=postgres://secret",
	buildArgs: "TOKEN=abc",
	password: "registry-pass",
	projectId: "p1",
	organizationId: "org-1",
	environmentId: "e1",
	project: { projectId: "p1", organizationId: "org-1" },
	environment: {
		environmentId: "e1",
		projectId: "p1",
		project: { projectId: "p1", organizationId: "org-1" },
	},
	mounts: [],
}));

vi.mock("@dokploy/server", () => {
	const fns = new Map<string, unknown>();
	return new Proxy(
		{},
		{
			has: (_, key) => typeof key === "string" && key !== "then",
			get: (_, key) => {
				if (typeof key !== "string" || key === "then") return undefined;
				if (key === "IS_CLOUD") return false;
				if (!fns.has(key)) {
					fns.set(
						key,
						vi.fn(async () => {
							state.calls.push(key);
							return SERVICE;
						}),
					);
				}
				return fns.get(key);
			},
		},
	);
});

vi.mock("@dokploy/server/db", () => {
	const rows = (value: unknown[]) =>
		Object.assign(Promise.resolve(value), {
			from: () => rows(value),
			innerJoin: () => rows(value),
			where: () => rows(value),
			set: () => rows(value),
			values: () => rows(value),
			returning: () => rows(value),
		});
	return {
		db: {
			select: () => rows([{ organizationId: "org-1" }]),
			update: () => rows([]),
			insert: () => rows([]),
			delete: () => rows([]),
			query: new Proxy(
				{},
				{
					get: (_, table) => ({
						findFirst: vi.fn(async () =>
							table === "member"
								? state.member
								: table === "projects"
									? { organizationId: "org-1", projectId: "p1" }
									: undefined,
						),
						findMany: vi.fn(async () => []),
					}),
				},
			),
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

vi.mock("@dokploy/server/lib/auth", () => ({ validateRequest: vi.fn() }));
vi.mock("@/server/api/utils/audit", () => ({
	audit: vi.fn(async () => undefined),
}));
vi.mock("@/server/queues/queueSetup", () => ({
	cleanQueuesByApplication: vi.fn(),
	cleanQueuesByCompose: vi.fn(),
	killDockerBuild: vi.fn(),
	myQueue: {
		add: vi.fn(async () => {
			state.calls.push("queue");
		}),
	},
}));

const { applicationRouter } = await import("@/server/api/routers/application");
const { postgresRouter } = await import("@/server/api/routers/postgres");
const { projectRouter } = await import("@/server/api/routers/project");
const { environmentRouter } = await import("@/server/api/routers/environment");
const permission = await import("@dokploy/server/services/permission");

let n = 0;
const caller = <T extends { createCaller: (ctx: never) => unknown }>(
	router: T,
) =>
	router.createCaller({
		session: { activeOrganizationId: "org-1", id: `s-${++n}` },
		user: { id: "user-1", email: "dev@example.test", role: "member" },
	} as never) as ReturnType<T["createCaller"]>;

const denied = async (promise: Promise<unknown>) => {
	const error = await promise.then(
		() => null,
		(e: Error) => e,
	);
	expect(error, "expected the call to be refused").not.toBeNull();
	expect(error?.message).toMatch(/access|permission|can't change/i);
};

beforeEach(() => {
	state.member = memberRow("member");
	state.bindings = [binding("deployer", "project", "p1")];
	state.flags = { "rbac.v2": true, "rbac.v2.flags": true };
	state.calls = [];
});

describe("Deployer on a project", () => {
	it.each(["deploy", "redeploy", "reload", "stop", "start"] as const)(
		"may %s its services",
		async (procedure) => {
			const app = caller(applicationRouter);
			const input =
				procedure === "reload"
					? { applicationId: "s1", appName: "web" }
					: { applicationId: "s1" };
			await expect(
				(app[procedure] as (i: unknown) => Promise<unknown>)(input),
			).resolves.not.toThrow();
			expect(state.calls.length).toBeGreaterThan(0);
		},
	);

	it("may cancel a deployment", async () => {
		await expect(
			permission.checkServicePermissionAndAccess(
				{ user: { id: "user-1" }, session: { activeOrganizationId: "org-1" } },
				"s1",
				{ deployment: ["cancel"] },
			),
		).resolves.toBeUndefined();
	});

	it("may read logs of its services", async () => {
		await expect(
			permission.checkServiceAccess(
				{ user: { id: "user-1" }, session: { activeOrganizationId: "org-1" } },
				"s1",
				"read",
			),
		).resolves.toBeUndefined();
	});

	it("cannot deploy services in a project it was not granted", async () => {
		await denied(caller(applicationRouter).deploy({ applicationId: "s4" }));
		expect(state.calls).not.toContain("queue");
	});

	it("cannot change service settings", async () => {
		await denied(
			caller(applicationRouter).update({ applicationId: "s1", name: "x" }),
		);
	});

	it("cannot write environment variables", async () => {
		await denied(
			caller(applicationRouter).saveEnvironment({
				applicationId: "s1",
				env: "A=1",
				buildArgs: "",
				buildSecrets: "",
				createEnvFile: true,
			}),
		);
	});

	it("cannot create or delete services", async () => {
		await denied(
			caller(applicationRouter).create({
				name: "new",
				environmentId: "e1",
			} as never),
		);
		await denied(
			permission.checkServiceAccess(
				{ user: { id: "user-1" }, session: { activeOrganizationId: "org-1" } },
				"s1",
				"delete",
			),
		);
	});

	it("cannot create or delete projects or environments", async () => {
		const ctx = {
			user: { id: "user-1" },
			session: { activeOrganizationId: "org-1" },
		};
		await denied(permission.checkProjectAccess(ctx, "create"));
		await denied(permission.checkProjectAccess(ctx, "delete", "p1"));
		await denied(permission.checkEnvironmentCreationPermission(ctx, "p1"));
		await denied(permission.checkEnvironmentDeletionPermission(ctx, "p1"));
	});

	it("cannot rename the project or its environments", async () => {
		state.member = memberRow("member", {
			accessedProjects: ["p1"],
			accessedEnvironments: ["e1"],
		});
		await denied(
			caller(projectRouter).update({ projectId: "p1", name: "renamed" }),
		);
		await denied(
			caller(environmentRouter).update({
				environmentId: "e1",
				name: "renamed",
			} as never),
		);
	});

	it("cannot rebuild a database, which wipes its volumes", async () => {
		await denied(caller(postgresRouter).rebuild({ postgresId: "s1" }));
	});

	it("sees a service without its variable values or credentials", async () => {
		const result = await caller(applicationRouter).one({
			applicationId: "s1",
		});
		expect(result.env).toBe("DATABASE_URL=••••");
		expect(JSON.stringify(result)).not.toContain("postgres://secret");
		expect(JSON.stringify(result)).not.toContain("registry-pass");
	});

	it("leaves values alone for a Developer on the same project", async () => {
		state.bindings = [binding("developer", "project", "p1")];
		const result = await caller(applicationRouter).one({
			applicationId: "s1",
		});
		expect(result.env).toBe("DATABASE_URL=postgres://secret");
	});

	it("the legacy engine is untouched while per-project access is off", async () => {
		state.flags = {};
		state.member = memberRow("member", { accessedServices: ["s1"] });
		const result = await caller(applicationRouter).one({
			applicationId: "s1",
		});
		expect(result.env).toBe("DATABASE_URL=postgres://secret");
	});
});
