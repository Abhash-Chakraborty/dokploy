import { beforeEach, describe, expect, it, vi } from "vitest";
import { binding, chainFor, memberRow } from "./world";

type ServerRow = {
	serverId: string;
	name: string;
	ipAddress: string;
	reserved: boolean;
	organizationId: string;
};

const state = vi.hoisted(() => ({
	member: {} as Record<string, unknown>,
	bindings: [] as unknown[],
	flags: {} as Record<string, boolean>,
	customRoles: [] as { role: string; permission: string }[],
	servers: [] as ServerRow[],
	// db.query.server.findFirst can't read its where clause here.
	serverById: null as string | null,
	domains: [] as { applicationId: string | null; composeId: string | null }[],
	entitled: true,
	session: null as unknown,
}));

const SERVICE = vi.hoisted(() => ({
	applicationId: "s1",
	appName: "web-abc",
	name: "web",
	serverId: null,
	sourceType: "docker",
	env: "DATABASE_URL=postgres://secret",
	environmentId: "e1",
	environment: {
		environmentId: "e1",
		projectId: "p1",
		project: { projectId: "p1", organizationId: "org-1" },
	},
	project: { projectId: "p1", organizationId: "org-1" },
	domains: [],
	mounts: [],
	ports: [],
	redirects: [],
	security: [],
	previewDeployments: [],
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
				if (key === "validateRequest") return async () => state.session;
				if (!fns.has(key))
					fns.set(
						key,
						vi.fn(async () => SERVICE),
					);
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
			onConflictDoUpdate: () => rows(value),
			onConflictDoNothing: () => rows(value),
		});
	const first = (table: string) => {
		switch (table) {
			case "member":
				return state.member;
			case "projects":
				return { organizationId: "org-1", projectId: "p1" };
			case "server":
				return state.servers.find((s) => s.serverId === state.serverById);
			default:
				return undefined;
		}
	};
	const many = (table: string) => {
		switch (table) {
			case "organizationRole":
				return state.customRoles;
			case "server":
				return state.servers;
			case "domains":
				return state.domains;
			case "abhashTeam":
				return [{ id: "team-1", name: "Ops" }];
			default:
				return [];
		}
	};
	return {
		db: {
			execute: async () => [],
			select: () => rows([{ organizationId: "org-1" }]),
			update: () => rows([]),
			insert: () => rows([]),
			delete: () => rows([]),
			query: new Proxy(
				{},
				{
					get: (_, table: string) => ({
						findFirst: vi.fn(async () => first(table)),
						findMany: vi.fn(async () => many(table)),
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
	"@dokploy/server/services/abhash/entitlements",
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		isEntitled: async () => state.entitled,
	}),
);

vi.mock(
	"@dokploy/server/services/abhash/rbac/scope",
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		bindingsFor: async () => state.bindings,
		ancestry: async (ref: Parameters<typeof chainFor>[0]) => chainFor(ref),
	}),
);

vi.mock("@dokploy/server/services/abhash/dns/server-address", () => ({
	localPublicTarget: async () => ({ ipv4: "203.0.113.10", ipv6: null }),
	serverPublicAddress: async (serverId: string) => ({
		ipv4: serverId === "srv-open" ? "198.51.100.20" : null,
		ipv6: null,
	}),
}));

vi.mock("@dokploy/server/lib/auth", () => ({ validateRequest: vi.fn() }));
vi.mock("@/server/api/utils/audit", () => ({
	audit: vi.fn(async () => undefined),
}));
vi.mock("@/server/queues/queueSetup", () => ({
	cleanQueuesByApplication: vi.fn(),
	cleanQueuesByCompose: vi.fn(),
	killDockerBuild: vi.fn(),
	myQueue: { add: vi.fn(async () => undefined) },
}));

const servers = await import("@dokploy/server/services/server");
const { explainAccess } = await import(
	"@dokploy/server/services/abhash/rbac/explain"
);
const { dnsAccessFor, mayReplaceAsService } = await import(
	"@dokploy/server/services/abhash/dns/domain-access"
);
const { userRouter } = await import("@/server/api/routers/user");
const { projectRouter } = await import("@/server/api/routers/project");

let n = 0;
const session = () => ({
	userId: "user-1",
	activeOrganizationId: "org-1",
	id: `s-${++n}`,
});
const ctx = () => ({ user: { id: "user-1" }, session: session() });
const callerAs = <T extends { createCaller: (ctx: never) => unknown }>(
	router: T,
	role = "member",
) =>
	router.createCaller({
		session: session(),
		user: {
			id: "user-1",
			email: "dev@example.test",
			role,
			ownerId: "owner-1",
		},
		actor: { type: "user", id: "user-1" },
	} as never) as ReturnType<T["createCaller"]>;

const OPEN: ServerRow = {
	serverId: "srv-open",
	name: "shared",
	ipAddress: "10.0.0.2",
	reserved: false,
	organizationId: "org-1",
};
const RESERVED: ServerRow = {
	serverId: "srv-db",
	name: "databases",
	ipAddress: "10.0.0.3",
	reserved: true,
	organizationId: "org-1",
};

const accessible = async () => [
	...(await servers.getAccessibleServerIds(session())),
];

beforeEach(() => {
	state.member = memberRow("member");
	state.bindings = [];
	state.flags = { "rbac.v2": true, "rbac.v2.flags": true };
	state.customRoles = [];
	state.servers = [OPEN, RESERVED];
	state.serverById = null;
	state.domains = [];
	state.entitled = true;
});

describe("reserved servers under role bindings", () => {
	it("are left out of what a grant on all projects gives", async () => {
		state.bindings = [binding("viewer", "organization", "")];
		expect(await accessible()).toEqual(["srv-open"]);
	});

	it("come with an explicit server grant, direct or through a team", async () => {
		state.bindings = [
			binding("viewer", "organization", ""),
			binding("viewer", "server", "srv-db"),
		];
		expect((await accessible()).sort()).toEqual(["srv-db", "srv-open"]);
		state.bindings = [
			binding("viewer", "server", "srv-db", {
				subjectType: "team",
				subjectId: "team-1",
			}),
		];
		expect(await accessible()).toEqual(["srv-db"]);
	});

	it("are all usable by owners and admins", async () => {
		for (const role of ["owner", "admin"]) {
			state.member = memberRow(role);
			expect((await accessible()).sort()).toEqual(["srv-db", "srv-open"]);
		}
	});

	it("leave non-reserved servers exactly as before", async () => {
		state.servers = [OPEN, { ...RESERVED, reserved: false }];
		state.bindings = [binding("developer", "organization", "")];
		expect((await accessible()).sort()).toEqual(["srv-db", "srv-open"]);
		state.bindings = [binding("developer", "project", "p1")];
		expect(await accessible()).toEqual([]);
	});

	it("refuse a reserved server on create and move checks", async () => {
		state.bindings = [binding("developer", "organization", "")];
		state.serverById = "srv-db";
		await expect(
			servers.assertReservedServerAccess(session(), "srv-db"),
		).rejects.toThrow(/reserved/);
		await expect(
			servers.assertServerAccess(session(), "srv-db"),
		).rejects.toThrow();
		state.serverById = "srv-open";
		await expect(
			servers.assertReservedServerAccess(session(), "srv-open"),
		).resolves.toBeUndefined();
		state.bindings.push(binding("viewer", "server", "srv-db"));
		state.serverById = "srv-db";
		await expect(
			servers.assertReservedServerAccess(session(), "srv-db"),
		).resolves.toBeUndefined();
	});
});

describe("reserved servers under the legacy engine", () => {
	beforeEach(() => {
		state.flags = {};
	});

	it("are left out of the all-servers fallback without a license", async () => {
		state.entitled = false;
		expect(await accessible()).toEqual(["srv-open"]);
		state.member = memberRow("member", { accessedServers: ["srv-db"] });
		expect((await accessible()).sort()).toEqual(["srv-db", "srv-open"]);
	});

	it("follow the member's server list with a license", async () => {
		state.member = memberRow("member", { accessedServers: ["srv-db"] });
		expect(await accessible()).toEqual(["srv-db"]);
	});

	it("stay usable by admins", async () => {
		state.member = memberRow("admin");
		state.entitled = false;
		expect((await accessible()).sort()).toEqual(["srv-db", "srv-open"]);
	});
});

describe("server grants on the Servers page", () => {
	const granted = async () => [
		...(await servers.getGrantedServerIds(session())),
	];

	it("list the servers granted one by one, directly or through a team", async () => {
		state.bindings = [
			binding("viewer", "server", "srv-db"),
			binding("viewer", "server", "srv-open", {
				subjectType: "team",
				subjectId: "team-1",
			}),
		];
		expect((await granted()).sort()).toEqual(["srv-db", "srv-open"]);
	});

	it("show nothing new to members without a server grant", async () => {
		state.bindings = [
			binding("viewer", "organization", ""),
			binding("project-admin", "project", "p1"),
		];
		expect(await granted()).toEqual([]);
	});

	it("are empty for admins, who see every server already", async () => {
		state.member = memberRow("admin");
		state.bindings = [binding("viewer", "server", "srv-db")];
		expect(await granted()).toEqual([]);
	});

	it("follow the legacy list under the legacy engine", async () => {
		state.flags = {};
		state.member = memberRow("member", { accessedServers: ["srv-db"] });
		expect(await granted()).toEqual(["srv-db"]);
	});
});

describe("effective access on a server", () => {
	const explain = async (serverId: string) => {
		state.serverById = serverId;
		const result = await explainAccess("user-1", "org-1", {
			type: "server",
			id: serverId,
		});
		return result?.use;
	};

	it("names the grant that lets a member use it", async () => {
		state.bindings = [
			binding("viewer", "server", "srv-db", {
				subjectType: "team",
				subjectId: "team-1",
			}),
		];
		expect(await explain("srv-db")).toMatchObject({
			usable: true,
			reserved: true,
			via: ["team Ops grant on this server"],
		});
	});

	it("says a grant on all projects skips a reserved server", async () => {
		state.bindings = [binding("developer", "organization", "")];
		const reserved = await explain("srv-db");
		expect(reserved?.usable).toBe(false);
		expect(reserved?.ignored[0]).toMatch(/skip reserved/);
		expect(await explain("srv-open")).toMatchObject({
			usable: true,
			via: ["direct Developer on all projects"],
		});
	});

	it("says admins can use every server", async () => {
		state.member = memberRow("admin");
		expect((await explain("srv-db"))?.usable).toBe(true);
	});
});

describe("host metrics token", () => {
	it("is refused to a project Viewer", async () => {
		state.bindings = [binding("viewer", "project", "p1")];
		await expect(callerAs(userRouter).getMetricsToken()).rejects.toThrow(
			/Docker/,
		);
	});

	it("goes to members whose organization role reads Docker", async () => {
		state.member = memberRow("ops");
		state.customRoles = [
			{
				role: "ops",
				permission: JSON.stringify({
					docker: ["read"],
					monitoring: ["read"],
				}),
			},
		];
		await expect(callerAs(userRouter).getMetricsToken()).resolves.toBeDefined();
	});

	it("goes to owners and admins", async () => {
		for (const role of ["owner", "admin"]) {
			state.member = memberRow(role);
			await expect(
				callerAs(userRouter, role).getMetricsToken(),
			).resolves.toBeDefined();
		}
	});
});

describe("duplicating a project", () => {
	const duplicate = () =>
		callerAs(projectRouter).duplicate({
			sourceEnvironmentId: "e1",
			name: "copy",
			includeServices: true,
			selectedServices: [{ id: "s1", type: "application" }],
		});
	const refusal = async () =>
		(
			await duplicate().then(
				() => null,
				(error: Error) => error,
			)
		)?.message ?? "";

	beforeEach(() => {
		state.member = memberRow("member", { canCreateProjects: true });
	});

	it("is refused to a Viewer, who can't read the source's variables", async () => {
		state.bindings = [binding("viewer", "project", "p1")];
		expect(await refusal()).toMatch(/environment variables/);
	});

	it("is refused to a Deployer, who can't create services there", async () => {
		state.bindings = [binding("deployer", "project", "p1")];
		expect(await refusal()).toMatch(/You can't duplicate/);
	});

	it("is allowed to a Developer on the source", async () => {
		state.bindings = [binding("developer", "project", "p1")];
		expect(await refusal()).not.toMatch(/You can't duplicate/);
	});
});

describe("DNS for a service's own domains", () => {
	it("follows the service's domain rights without the provider right", async () => {
		state.bindings = [binding("developer", "project", "p1")];
		expect(await dnsAccessFor(ctx(), "s1")).toEqual({
			read: true,
			create: true,
			update: true,
			delete: true,
			serviceOnly: true,
			connect: false,
		});
	});

	it("is read-only for a Viewer and nothing for other services", async () => {
		state.bindings = [binding("viewer", "project", "p1")];
		expect(await dnsAccessFor(ctx(), "s1")).toMatchObject({
			read: true,
			create: false,
			delete: false,
		});
		expect(await dnsAccessFor(ctx(), "s4")).toMatchObject({
			read: false,
			create: false,
			update: false,
			delete: false,
		});
	});

	it("gives nothing outside a service without the provider right", async () => {
		state.bindings = [binding("developer", "project", "p1")];
		expect(await dnsAccessFor(ctx(), null)).toMatchObject({
			read: false,
			create: false,
			connect: false,
		});
	});

	it("keeps the provider right for admins", async () => {
		state.member = memberRow("admin");
		expect(await dnsAccessFor(ctx(), "s1")).toMatchObject({
			create: true,
			update: true,
			serviceOnly: false,
			connect: true,
		});
	});

	it("replaces only records that point at the organization's servers", async () => {
		const replace = (content: string) =>
			mayReplaceAsService("org-1", "app.example.com", "s1", [
				{ type: "A", content },
			]);
		expect(await replace("198.51.100.20")).toBe(true);
		expect(await replace("203.0.113.10")).toBe(true);
		expect(await replace("192.0.2.99")).toBe(false);
		expect(
			await mayReplaceAsService("org-1", "app.example.com", "s1", [
				{ type: "CNAME", content: "elsewhere.example.net" },
			]),
		).toBe(false);
	});

	it("never replaces a host another service has a domain on", async () => {
		state.domains = [
			{ applicationId: "s1", composeId: null },
			{ applicationId: "s9", composeId: null },
		];
		expect(
			await mayReplaceAsService("org-1", "app.example.com", "s1", [
				{ type: "A", content: "198.51.100.20" },
			]),
		).toBe(false);
	});
});
