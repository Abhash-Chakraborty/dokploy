import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { binding, chainFor, memberRow } from "./world";

const state = vi.hoisted(() => ({
	member: {} as Record<string, unknown>,
	meta: undefined as { apiKeysOff: boolean } | undefined,
	customRoles: [] as unknown[],
	bindings: [] as unknown[],
	flags: {} as Record<string, boolean>,
	session: null as unknown,
}));

const SERVICE = vi.hoisted(() => ({
	applicationId: "s1",
	appName: "web",
	name: "web",
	serverId: null,
	sourceType: "docker",
	env: "DATABASE_URL=postgres://secret",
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
								: table === "abhashMemberMeta"
									? state.meta
									: table === "projects"
										? { organizationId: "org-1", projectId: "p1" }
										: undefined,
						),
						findMany: vi.fn(async () =>
							table === "organizationRole" ? state.customRoles : [],
						),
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
	myQueue: { add: vi.fn(async () => undefined) },
}));

const permission = await import("@dokploy/server/services/permission");
const { apiKeyAllowedFor } = await import(
	"@dokploy/server/services/abhash/rbac"
);
const { applicationRouter } = await import("@/server/api/routers/application");
const { serverRouter } = await import("@/server/api/routers/server");
const { settingsRouter } = await import("@/server/api/routers/settings");
const { abhashAccessRouter } = await import(
	"@/server/api/routers/abhash/access"
);
const { default: mcpHandler } = await import("@/server/routes/mcp");

let n = 0;
const ctx = () => ({
	user: { id: "user-1" },
	session: { activeOrganizationId: "org-1", id: `s-${++n}` },
});

// What validateRequest hands tRPC for a member's key: the member's own role.
const keyCaller = <T extends { createCaller: (ctx: never) => unknown }>(
	router: T,
) =>
	router.createCaller({
		session: { activeOrganizationId: "org-1", id: `k-${++n}` },
		user: { id: "user-1", email: "dev@example.test", role: "member" },
		actor: { type: "apiKey", id: "user-1", keyId: "key-1" },
	} as never) as ReturnType<T["createCaller"]>;

const refused = async (promise: Promise<unknown>) => {
	const error = await promise.then(
		() => null,
		(e: Error) => e,
	);
	expect(error, "expected the call to be refused").not.toBeNull();
};

beforeEach(() => {
	state.member = memberRow("member");
	state.meta = undefined;
	state.customRoles = [];
	state.bindings = [binding("developer", "project", "p1")];
	state.flags = { "rbac.v2": true, "rbac.v2.flags": true };
	state.session = null;
});

describe("personal API keys under role bindings", () => {
	it("are allowed for a member by default", async () => {
		await expect(
			permission.checkPermission(ctx(), { api: ["read"] }),
		).resolves.toBeUndefined();
		const flags = await permission.resolvePermissions(ctx());
		expect(flags.api.read).toBe(true);
	});

	it("are refused once an admin switches them off", async () => {
		state.meta = { apiKeysOff: true };
		await refused(permission.checkPermission(ctx(), { api: ["read"] }));
		const flags = await permission.resolvePermissions(ctx());
		expect(flags.api.read).toBe(false);
	});

	it("follow the engine before the flags are applied too", async () => {
		state.flags = { "rbac.v2": true };
		expect((await permission.resolvePermissions(ctx())).api.read).toBe(true);
		state.meta = { apiKeysOff: true };
		expect((await permission.resolvePermissions(ctx())).api.read).toBe(false);
	});

	it("stay off even when a custom role grants API access", async () => {
		state.member = memberRow("support");
		state.customRoles = [
			{ role: "support", permission: JSON.stringify({ api: ["read"] }) },
		];
		await expect(
			permission.checkPermission(ctx(), { api: ["read"] }),
		).resolves.toBeUndefined();
		state.meta = { apiKeysOff: true };
		await refused(permission.checkPermission(ctx(), { api: ["read"] }));
	});

	it("cannot be switched off for owners and admins", async () => {
		state.meta = { apiKeysOff: true };
		for (const role of ["owner", "admin"]) {
			state.member = memberRow(role);
			await expect(
				permission.checkPermission(ctx(), { api: ["read"] }),
			).resolves.toBeUndefined();
			expect(await apiKeyAllowedFor({ id: "member-1", role })).toBe(true);
		}
	});

	it("stop working on the next request when switched off", async () => {
		expect(await apiKeyAllowedFor({ id: "member-1", role: "member" })).toBe(
			true,
		);
		state.meta = { apiKeysOff: true };
		expect(await apiKeyAllowedFor({ id: "member-1", role: "member" })).toBe(
			false,
		);
	});
});

describe("the legacy engine is unchanged", () => {
	beforeEach(() => {
		state.flags = {};
		state.meta = { apiKeysOff: true };
	});

	it("still needs the Access to API/CLI switch", async () => {
		await refused(permission.checkPermission(ctx(), { api: ["read"] }));
		state.member = memberRow("member", { canAccessToAPI: true });
		await expect(
			permission.checkPermission(ctx(), { api: ["read"] }),
		).resolves.toBeUndefined();
	});

	it("never checks keys after creation", async () => {
		expect(await apiKeyAllowedFor({ id: "member-1", role: "member" })).toBe(
			true,
		);
	});
});

describe("a member's key has the member's access", () => {
	it("reads a service the member was granted", async () => {
		const app = await keyCaller(applicationRouter).one({ applicationId: "s1" });
		expect(app.applicationId).toBe("s1");
	});

	it("cannot read a service the member was not granted", async () => {
		await refused(keyCaller(applicationRouter).one({ applicationId: "s4" }));
	});

	it("never receives credentials, even where the member may reveal them", async () => {
		const signedIn = await applicationRouter
			.createCaller({
				session: { activeOrganizationId: "org-1", id: `s-${++n}` },
				user: { id: "user-1", email: "dev@example.test", role: "member" },
				actor: { type: "user", id: "user-1" },
			} as never)
			.one({ applicationId: "s1" });
		// Guards against a vacuous pass: the same member signed in does see it.
		expect(JSON.stringify(signedIn)).toContain("registry-pass");
		const app = await keyCaller(applicationRouter).one({ applicationId: "s1" });
		expect(JSON.stringify(app)).not.toContain("registry-pass");
		expect(JSON.stringify(app)).not.toContain("postgres://secret");
	});

	it("cannot reach admin areas", async () => {
		await refused(keyCaller(serverRouter).one({ serverId: "srv-1" }));
		await refused(keyCaller(settingsRouter).reloadServer());
		await refused(keyCaller(abhashAccessRouter).members.list());
		await refused(
			keyCaller(abhashAccessRouter).members.setApiKeys({
				memberId: "member-2",
				enabled: false,
			}),
		);
		await refused(keyCaller(abhashAccessRouter).setEnabled({ enabled: false }));
	});
});

describe("MCP with a member's key", () => {
	const post = async (body: unknown) => {
		const req = Object.assign(
			Readable.from([Buffer.from(JSON.stringify(body))]),
			{
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-api-key": "member-key",
				},
			},
		);
		const res = {
			status: 0,
			body: "",
			headers: {} as Record<string, unknown>,
			setHeader(name: string, value: unknown) {
				this.headers[name] = value;
			},
			writeHead(status: number) {
				this.status = status;
				return this;
			},
			end(chunk?: string) {
				this.body = chunk ?? "";
			},
		};
		await mcpHandler(req as never, res as never);
		return { status: res.status, json: res.body ? JSON.parse(res.body) : null };
	};

	const call = (name: string, args: Record<string, unknown>) =>
		post({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		});

	beforeEach(() => {
		state.session = {
			session: { userId: "user-1", activeOrganizationId: "org-1" },
			user: { id: "user-1", email: "dev@example.test", role: "member" },
			apiKey: { id: "key-1", name: "laptop" },
		};
	});

	it("refuses a request without a valid key", async () => {
		state.session = { session: null, user: null };
		expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(
			401,
		);
	});

	it("reads a granted service with credentials masked", async () => {
		const { json } = await call("get_application", { applicationId: "s1" });
		expect(json.result.isError).toBe(false);
		const text = json.result.content[0].text as string;
		expect(text).toContain('"applicationId": "s1"');
		expect(text).not.toContain("registry-pass");
		expect(text).not.toContain("postgres://secret");
	});

	it("is refused a service the member was not granted", async () => {
		const { json } = await call("get_application", { applicationId: "s4" });
		expect(json.result.isError).toBe(true);
		expect(json.result.content[0].text).toMatch(/access/i);
	});

	it("is refused admin-only tools", async () => {
		const { json } = await call("list_servers", {});
		expect(json.result.isError).toBe(true);
	});
});
