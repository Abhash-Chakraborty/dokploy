import { DEFAULT_MESH_SETTINGS } from "@dokploy/server/db/schema";
import { headscale } from "@dokploy/server/services/abhash/mesh/headscale";
import {
	addToArray,
	addToObject,
	elementLines,
	parseHujson,
	removeFromArray,
} from "@dokploy/server/services/abhash/mesh/hujson";
import { netbird } from "@dokploy/server/services/abhash/mesh/netbird";
import {
	buildNetworkJson,
	checkNetworkEdit,
	type NbState,
	planNetworkApply,
	readNetworkJson,
} from "@dokploy/server/services/abhash/mesh/netbird-network";
import { diffLines } from "@dokploy/server/services/abhash/mesh/policy";
import {
	checkTailnetEdit,
	controlGrant,
} from "@dokploy/server/services/abhash/mesh/policy-guard";
import { tailscale } from "@dokploy/server/services/abhash/mesh/tailscale";
import {
	MeshApiError,
	MeshNotOffered,
	offered,
} from "@dokploy/server/services/abhash/mesh/types";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/db", () => ({ db: {} }));

type Call = {
	method: string;
	path: string;
	headers: Record<string, string>;
	body: unknown;
};
type Reply = {
	status?: number;
	body: unknown;
	headers?: Record<string, string>;
};

let calls: Call[] = [];

const stubFetch = (routes: Record<string, Reply>) => {
	calls = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string, init: RequestInit = {}) => {
			const url = new URL(input);
			const headers = Object.fromEntries(
				Object.entries((init.headers ?? {}) as Record<string, string>).map(
					([key, value]) => [key.toLowerCase(), value],
				),
			);
			const method = init.method ?? "GET";
			let body: unknown = null;
			if (typeof init.body === "string") {
				try {
					body = JSON.parse(init.body);
				} catch {
					body = init.body;
				}
			}
			const path = `${url.pathname}${url.search}`;
			calls.push({ method, path, headers, body });
			const reply =
				routes[`${method} ${path}`] ?? routes[`${method} ${url.pathname}`];
			if (!reply) return new Response("not stubbed", { status: 404 });
			return new Response(
				typeof reply.body === "string"
					? reply.body
					: JSON.stringify(reply.body),
				{ status: reply.status ?? 200, headers: reply.headers },
			);
		}),
	);
};

afterEach(() => {
	vi.unstubAllGlobals();
});

const context = (overrides: Partial<typeof DEFAULT_MESH_SETTINGS> = {}) => ({
	baseUrl: "https://mesh.example.com",
	token: "test-token",
	settings: { ...DEFAULT_MESH_SETTINGS, ...overrides },
});

describe("hujson edits", () => {
	const text = `{
	// who owns what
	"tagOwners": {
		"tag:web": ["group:ops"], // the web tier
	},
	"grants": [
		{ "src": ["group:ops"], "dst": ["tag:web"], "ip": ["*"] },
	],
}`;

	it("parses comments and trailing commas", () => {
		expect(parseHujson(text)).toEqual({
			tagOwners: { "tag:web": ["group:ops"] },
			grants: [{ src: ["group:ops"], dst: ["tag:web"], ip: ["*"] }],
		});
	});

	it("reports the line of a syntax error", () => {
		expect(() => parseHujson('{\n"a": 1,\n"b": ]\n}')).toThrow(/Line 3/);
	});

	it("adds and removes entries without touching comments", () => {
		let next = addToObject(text, "tagOwners", "tag:db", []);
		next = addToArray(next, "grants", {
			src: ["tag:web"],
			dst: ["tag:db"],
			ip: ["tcp:5432"],
		});
		expect(next).toContain("// who owns what");
		expect(next).toContain("// the web tier");
		const parsed = parseHujson<{ tagOwners: object; grants: unknown[] }>(next);
		expect(Object.keys(parsed.tagOwners)).toEqual(["tag:web", "tag:db"]);
		expect(parsed.grants).toHaveLength(2);
		const removed = removeFromArray(next, "grants", (value) =>
			JSON.stringify(value).includes("5432"),
		);
		expect(parseHujson<{ grants: unknown[] }>(removed).grants).toHaveLength(1);
		expect(removed).toContain("// the web tier");
	});

	it("creates a missing section", () => {
		const next = addToArray('{\n\t"acls": [],\n}', "grants", { src: ["*"] });
		expect(parseHujson(next)).toEqual({ acls: [], grants: [{ src: ["*"] }] });
	});

	it("finds the lines of each element", () => {
		expect(
			elementLines(text, "grants").map(({ from, to }) => [from, to]),
		).toEqual([[7, 7]]);
	});
});

describe("guarding a tailnet policy edit", () => {
	const before = {
		tagOwners: { "tag:dokploy-control": [], "tag:dokploy-server": [] },
		grants: [
			controlGrant("dokploy", 22),
			{ src: ["group:ops"], dst: ["*"], ip: ["*"] },
		],
	};

	it("lets the owner change their own entries", () => {
		const after = { ...before, grants: [controlGrant("dokploy", 22)] };
		expect(checkTailnetEdit("dokploy", 22, before, after)).toEqual([]);
	});

	it("refuses removing Dokploy's grant and says it cuts SSH", () => {
		const after = { ...before, grants: [] };
		const problems = checkTailnetEdit("dokploy", 22, before, after);
		expect(problems.some((line) => line.includes("managed by Dokploy"))).toBe(
			true,
		);
		expect(
			problems.some((line) => line.includes("reach your servers over SSH")),
		).toBe(true);
	});

	it("refuses adding entries shaped like Dokploy's", () => {
		const after = {
			...before,
			grants: [...before.grants, controlGrant("dokploy", 2222)],
		};
		expect(checkTailnetEdit("dokploy", 22, before, after)[0]).toMatch(
			/Dokploy adds those itself/,
		);
	});
});

const state = (): NbState => ({
	peers: [
		{ id: "p1", name: "web-1", ip: "100.64.0.1", connected: true },
		{ id: "p2", name: "laptop", ip: "100.64.0.2", connected: true },
	],
	groups: [
		{ id: "g-all", name: "All", peers: [] },
		{ id: "g-control", name: "dokploy-control", peers: [] },
		{
			id: "g-servers",
			name: "dokploy-servers",
			peers: [{ id: "p1", name: "web-1" }],
		},
		{ id: "g-ops", name: "ops", peers: [{ id: "p2", name: "laptop" }] },
		{ id: "g-idp", name: "Engineering", issued: "jwt", peers: [] },
	],
	policies: [
		{
			id: "pol-ssh",
			name: "dokploy-control-to-servers",
			enabled: true,
			rules: [
				{
					id: "r1",
					name: "dokploy-control-to-servers",
					enabled: true,
					action: "accept",
					bidirectional: false,
					protocol: "tcp",
					ports: ["22", "4500"],
					sources: [{ id: "g-control", name: "dokploy-control" }],
					destinations: [{ id: "g-servers", name: "dokploy-servers" }],
				},
			],
		},
		{
			id: "pol-ops",
			name: "ops-to-servers",
			enabled: true,
			rules: [
				{
					id: "r2",
					name: "ops",
					enabled: true,
					action: "accept",
					bidirectional: false,
					protocol: "all",
					sources: [{ id: "g-ops", name: "ops" }],
					destinations: [{ id: "g-servers", name: "dokploy-servers" }],
				},
			],
		},
	],
	routes: [],
	nameservers: [],
	postures: [{ id: "pc-old", name: "old-check", checks: {} }],
});

describe("network.json for NetBird", () => {
	it("writes groups and policies by name, leaving out system groups", () => {
		const doc = buildNetworkJson(state());
		expect(doc.groups.map((group) => group.name)).toEqual([
			"dokploy-control",
			"dokploy-servers",
			"ops",
		]);
		expect(doc.groups.find((group) => group.name === "ops")?.peers).toEqual([
			"laptop",
		]);
		expect(doc.policies[1]?.rules[0]?.sources).toEqual(["ops"]);
	});

	it("rejects unknown groups and devices", () => {
		const doc = buildNetworkJson(state());
		doc.policies[1]?.rules[0]?.sources.push("nobody");
		doc.groups[2]?.peers.push("ghost");
		const { problems } = readNetworkJson(JSON.stringify(doc), state());
		expect(problems).toEqual([
			'Group "ops" names device "ghost", which isn\'t in the network',
			'Policy "ops-to-servers" uses group "nobody", which isn\'t defined',
		]);
	});

	it("refuses edits to Dokploy's policy and drop rules that cut SSH", () => {
		const before = buildNetworkJson(state());
		const after = structuredClone(before);
		const own = after.policies.find(
			(policy) => policy.name === "dokploy-control-to-servers",
		);
		if (own) own.enabled = false;
		after.policies.push({
			name: "block",
			enabled: true,
			rules: [
				{
					name: "no-ssh",
					enabled: true,
					action: "drop",
					bidirectional: false,
					protocol: "tcp",
					ports: ["22"],
					sources: ["All"],
					destinations: ["dokploy-servers"],
				},
			],
		});
		const problems = checkNetworkEdit("dokploy", 22, before, after);
		expect(problems).toContain(
			'Policy "dokploy-control-to-servers" is managed by Dokploy; change it in the secure network settings instead',
		);
		expect(problems.some((line) => line.includes('Rule "no-ssh"'))).toBe(true);
		expect(problems.some((line) => line.includes("turns off"))).toBe(true);
	});

	it("applies in dependency order and deletes in reverse", () => {
		const current = state();
		const doc = buildNetworkJson(current);
		doc.postureChecks = [
			{
				name: "new-check",
				checks: { nb_version_check: { min_version: "0.40.0" } },
			},
		];
		doc.groups.push({ name: "db", peers: ["web-1"] });
		const ops = doc.policies.find((policy) => policy.name === "ops-to-servers");
		if (ops) {
			ops.postureChecks = ["new-check"];
			ops.rules[0]?.destinations.push("db");
		}
		const { calls: planned, known } = planNetworkApply(current, doc);
		expect(planned.map((call) => call.label)).toEqual([
			"create device check new-check",
			"create group db",
			"update policy ops-to-servers",
			"delete device check old-check",
		]);
		known.set("group:db", "g-db");
		known.set("posture:new-check", "pc-new");
		const body = planned[2]?.resolve?.(known) as {
			source_posture_checks: string[];
			rules: { id?: string; destinations: string[] }[];
		};
		expect(body.source_posture_checks).toEqual(["pc-new"]);
		expect(body.rules[0]?.destinations).toEqual(["g-servers", "g-db"]);
		expect(body.rules[0]?.id).toBe("r2");
	});

	it("makes no calls when nothing changed", () => {
		const current = state();
		expect(planNetworkApply(current, buildNetworkJson(current)).calls).toEqual(
			[],
		);
	});
});

describe("netbird controls", () => {
	const peer = {
		id: "p2",
		name: "laptop",
		ssh_enabled: false,
		login_expiration_enabled: true,
		inactivity_expiration_enabled: false,
		approval_required: true,
	};

	it("approves a peer with the full body NetBird requires", async () => {
		stubFetch({
			"GET /api/peers/p2": { body: peer },
			"PUT /api/peers/p2": { body: peer },
		});
		await netbird(context()).approveDevice?.("p2");
		expect(calls[1]?.body).toEqual({
			name: "laptop",
			ssh_enabled: false,
			login_expiration_enabled: true,
			inactivity_expiration_enabled: false,
			approval_required: false,
		});
	});

	it("turns key expiry off for a server", async () => {
		stubFetch({
			"GET /api/peers/p2": { body: peer },
			"PUT /api/peers/p2": { body: peer },
		});
		await netbird(context()).setKeyExpiry?.("p2", true);
		expect(calls[1]?.body).toMatchObject({ login_expiration_enabled: false });
	});

	it("updates its SSH policy when the port changes", async () => {
		stubFetch({
			"GET /api/groups": {
				body: [
					{ id: "g-control", name: "dokploy-control" },
					{ id: "g-servers", name: "dokploy-servers" },
				],
			},
			"GET /api/policies": { body: state().policies },
			"PUT /api/policies/pol-ssh": { body: {} },
		});
		const plan = await netbird(context({ sshPort: 2222 })).ensurePolicy(false);
		expect(plan.create).toEqual(["update policy dokploy-control-to-servers"]);
		const put = calls.find((call) => call.method === "PUT");
		expect(put?.body).toMatchObject({
			rules: [{ id: "r1", ports: ["2222", "4500"], sources: ["g-control"] }],
		});
	});

	it("puts Dokploy's own peer into the control group", async () => {
		stubFetch({
			"GET /api/groups": {
				body: [{ id: "g-control", name: "dokploy-control" }],
			},
			"GET /api/groups/g-control": {
				body: { id: "g-control", name: "dokploy-control", peers: [] },
			},
			"PUT /api/groups/g-control": { body: {} },
		});
		expect(await netbird(context()).ensureControlPeer?.("p9")).toBe(true);
		expect(calls.at(-1)?.body).toEqual({
			name: "dokploy-control",
			peers: ["p9"],
		});
	});

	it("revokes a setup key, keeping its groups", async () => {
		stubFetch({
			"GET /api/setup-keys/k1": { body: { id: "k1", auto_groups: ["g-ops"] } },
			"PUT /api/setup-keys/k1": { body: {} },
		});
		await netbird(context()).revokeKey?.("k1");
		expect(calls[1]?.body).toEqual({ revoked: true, auto_groups: ["g-ops"] });
	});
});

describe("tailscale controls", () => {
	it("authorizes a device and turns its key expiry off", async () => {
		stubFetch({
			"POST /api/v2/device/n1/authorized": { body: "" },
			"POST /api/v2/device/n1/key": { body: "" },
		});
		const client = tailscale(context());
		await client.approveDevice?.("n1");
		await client.setKeyExpiry?.("n1", true);
		expect(calls.map((call) => call.body)).toEqual([
			{ authorized: true },
			{ keyExpiryDisabled: true },
		]);
	});

	it("approves an exit node by turning on both default routes", async () => {
		stubFetch({
			"GET /api/v2/device/n1/routes": {
				body: { enabledRoutes: ["10.0.0.0/24"] },
			},
			"POST /api/v2/device/n1/routes": { body: {} },
		});
		await tailscale(context()).setRouteEnabled?.(
			{
				id: "n1:exit",
				network: "Exit node",
				enabled: false,
				deviceId: "n1",
				exitNode: true,
				pending: true,
			},
			true,
		);
		expect(calls[1]?.body).toEqual({
			routes: ["10.0.0.0/24", "0.0.0.0/0", "::/0"],
		});
	});

	it("reads warnings from validate as fine and errors as problems", async () => {
		stubFetch({
			"POST /api/v2/tailnet/-/acl/validate": {
				body: {
					message: "test(s) failed",
					data: [{ user: "a@example.com", errors: ["can't reach tag:db"] }],
				},
			},
		});
		expect(await tailscale(context()).validatePolicy?.("{}")).toEqual([
			"a@example.com: can't reach tag:db",
		]);
		stubFetch({
			"POST /api/v2/tailnet/-/acl/validate": {
				body: { message: "warning(s) found", data: [{ warnings: ["x"] }] },
			},
		});
		expect(await tailscale(context()).validatePolicy?.("{}")).toEqual([]);
	});
});

describe("headscale controls", () => {
	it("treats a database policy that was never set as empty and writable", async () => {
		stubFetch({
			"GET /api/v1/policy": {
				status: 500,
				body: {
					code: 2,
					message: "loading ACL from database: acl policy not found",
				},
			},
		});
		const doc = await headscale(context()).readPolicy?.();
		expect(doc).toMatchObject({ format: "hujson", content: "" });
		expect(doc?.readOnly).toBeUndefined();
	});

	it("shows a file-mode policy read-only", async () => {
		stubFetch({ "GET /api/v1/policy": { body: { policy: "{}" } } });
		expect((await headscale(context()).readPolicy?.())?.readOnly).toMatch(
			/policy.mode: file/,
		);
	});

	it("refuses a write when the policy moved, using updatedAt", async () => {
		stubFetch({
			"GET /api/v1/policy": {
				body: { policy: "{}", updatedAt: "2026-12-12T10:00:00Z" },
			},
		});
		await expect(
			headscale(context()).writePolicy?.("{}", "2026-12-11T10:00:00Z"),
		).rejects.toThrow(/changed since it was read/);
	});

	it("reads 0.26+ routes from nodes and approves through the node", async () => {
		const node = {
			id: "7",
			name: "gw",
			availableRoutes: ["10.1.0.0/16", "0.0.0.0/0", "::/0"],
			approvedRoutes: ["10.1.0.0/16"],
		};
		stubFetch({
			"GET /api/v1/node": { body: { nodes: [node] } },
			"POST /api/v1/node/7/approve_routes": { body: {} },
		});
		const client = headscale(context());
		const routes = (await client.listRoutes?.()) ?? [];
		expect(routes.map((route) => [route.network, route.enabled])).toEqual([
			["10.1.0.0/16", true],
			["Exit node", false],
		]);
		await client.setRouteEnabled?.(routes[1] as (typeof routes)[number], true);
		expect(calls.at(-1)?.body).toEqual({
			routes: ["10.1.0.0/16", "0.0.0.0/0", "::/0"],
		});
	});

	it("falls back to the routes API before 0.26", async () => {
		stubFetch({
			"GET /api/v1/node": { body: { nodes: [{ id: "7", name: "gw" }] } },
			"GET /api/v1/routes": {
				body: {
					routes: [
						{
							id: "3",
							prefix: "10.2.0.0/16",
							enabled: false,
							node: { id: "7", name: "gw" },
						},
					],
				},
			},
		});
		const routes = (await headscale(context()).listRoutes?.()) ?? [];
		expect(routes[0]).toMatchObject({
			id: "3",
			network: "10.2.0.0/16",
			pending: true,
		});
	});

	it("never offers turning key expiry on or off", () => {
		expect(headscale(context()).capabilities().expiry).toBe(false);
	});
});

describe("not offered", () => {
	it("turns a 404 into a not-offered answer", async () => {
		await expect(
			offered("Device checks", async () => {
				throw new MeshApiError("GET /posture-checks failed: 404", 404);
			}),
		).rejects.toBeInstanceOf(MeshNotOffered);
	});
});

describe("line diff", () => {
	it("marks added and removed lines", () => {
		expect(diffLines("a\nb\nc", "a\nx\nc")).toEqual([
			{ kind: "same", text: "a", line: 1 },
			{ kind: "add", text: "x", line: 2 },
			{ kind: "del", text: "b", line: 2 },
			{ kind: "same", text: "c", line: 3 },
		]);
	});
});
