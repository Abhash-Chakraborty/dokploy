import { DEFAULT_MESH_SETTINGS } from "@dokploy/server/db/schema";
import {
	readProbe,
	tailscaleFlavor,
} from "@dokploy/server/services/abhash/mesh/detect";
import { parseHujson } from "@dokploy/server/services/abhash/mesh/hujson";
import {
	hasHujsonComments,
	TAILSCALE_API_URL,
	tailscale,
} from "@dokploy/server/services/abhash/mesh/tailscale";
import { afterEach, describe, expect, it, vi } from "vitest";

type Call = {
	method: string;
	url: string;
	headers: Record<string, string>;
	body: unknown;
};

type Reply = {
	status?: number;
	body: unknown;
	headers?: Record<string, string>;
};

let calls: Call[] = [];

const parseBody = (text: string) => {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
};

/** Routes are "METHOD /path" with an optional "|accept" suffix. */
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
			calls.push({
				method,
				url: input,
				headers,
				body: typeof init.body === "string" ? parseBody(init.body) : null,
			});
			const key = `${method} ${url.pathname}`;
			const reply = routes[`${key}|${headers.accept}`] ?? routes[key];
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
	baseUrl: TAILSCALE_API_URL,
	token: "tskey-api-test",
	settings: { ...DEFAULT_MESH_SETTINGS, ...overrides },
});

const ACL = "/api/v2/tailnet/-/acl";

describe("tailscale provider", () => {
	it("creates a single-use, pre-approved, tagged auth key", async () => {
		stubFetch({
			"POST /api/v2/tailnet/-/keys": {
				body: {
					id: "k1",
					key: "tskey-auth-k1-secret",
					expires: "2026-12-10T13:00:00Z",
				},
			},
		});
		const key = await tailscale(context()).createEnrollmentKey("dokploy-web");
		expect(key).toEqual({
			key: "tskey-auth-k1-secret",
			expiresAt: "2026-12-10T13:00:00Z",
		});
		expect(calls[0]?.headers.authorization).toBe("Bearer tskey-api-test");
		expect(calls[0]?.url).toBe(
			"https://api.tailscale.com/api/v2/tailnet/-/keys",
		);
		expect(calls[0]?.body).toEqual({
			keyType: "auth",
			description: "dokploy-web",
			expirySeconds: 3600,
			capabilities: {
				devices: {
					create: {
						reusable: false,
						ephemeral: false,
						preauthorized: true,
						tags: ["tag:dokploy-server"],
					},
				},
			},
		});
	});

	it("tags keys with the configured prefix and keeps descriptions valid", async () => {
		stubFetch({
			"POST /api/v2/tailnet/-/keys": { body: { key: "tskey-auth-x" } },
		});
		await tailscale(context({ groupPrefix: "acme" })).createEnrollmentKey(
			`acme.web_${"x".repeat(80)}`,
		);
		const body = calls[0]?.body as {
			description: string;
			capabilities: { devices: { create: { tags: string[] } } };
		};
		expect(body.capabilities.devices.create.tags).toEqual(["tag:acme-server"]);
		expect(body.description).toMatch(/^[A-Za-z0-9 -]{1,50}$/);
	});

	it("fails loudly when no key comes back", async () => {
		stubFetch({ "POST /api/v2/tailnet/-/keys": { body: {} } });
		await expect(
			tailscale(context()).createEnrollmentKey("dokploy-web"),
		).rejects.toThrow(/no auth key/);
	});

	it("maps devices to peers by node ID, machine name and IPv4", async () => {
		stubFetch({
			"GET /api/v2/tailnet/-/devices": {
				body: {
					devices: [
						{
							id: "92960230385",
							nodeId: "n292kg92CNTRL",
							name: "dokploy-web.tail1234.ts.net",
							hostname: "web-01",
							addresses: ["fd7a:115c:a1e0::1", "100.87.74.78"],
							clientVersion: "1.76.1",
							os: "linux",
							connectedToControl: true,
						},
						{
							id: "123",
							hostname: "laptop",
							addresses: [],
							connectedToControl: false,
							lastSeen: "2026-12-01T05:23:30Z",
						},
					],
				},
			},
		});
		const peers = await tailscale(context()).listPeers();
		expect(peers).toEqual([
			{
				id: "n292kg92CNTRL",
				name: "dokploy-web",
				ip: "100.87.74.78",
				hostname: "dokploy-web.tail1234.ts.net",
				connected: true,
				lastSeen: undefined,
				version: "1.76.1",
				os: "linux",
			},
			{
				id: "123",
				name: "laptop",
				ip: "",
				hostname: undefined,
				connected: false,
				lastSeen: "2026-12-01T05:23:30Z",
				version: undefined,
				os: undefined,
			},
		]);
	});

	it("deletes a device by its ID", async () => {
		stubFetch({ "DELETE /api/v2/device/n292kg92CNTRL": { body: "" } });
		await tailscale(context()).removePeer("n292kg92CNTRL");
		expect(calls[0]?.method).toBe("DELETE");
	});

	it("joins with the auth key, DNS left alone and Tailscale SSH off", () => {
		const command = tailscale(context()).joinCommand(
			"tskey-auth-k1",
			"dokploy-web",
		);
		expect(command).toContain("https://tailscale.com/install.sh");
		expect(command).toContain(
			"tailscale up --auth-key='tskey-auth-k1' --hostname='dokploy-web'",
		);
		expect(command).toContain("--accept-dns=false");
		expect(command).toContain("--ssh=false");
		expect(command).not.toContain("--login-server");
		expect(
			tailscale(context({ manageDns: true })).joinCommand("k", "h"),
		).not.toContain("--accept-dns");
	});
});

describe("tailscale policy", () => {
	const foreign = `{
	// Our ops team
	"groups": { "group:ops": ["ops@example.com"] },
	"tagOwners": {
		"tag:prod": ["group:ops"], // production boxes
	},
	"acls": [{ "action": "accept", "src": ["*"], "dst": ["*:*"] }],
	"grants": [
		{ "src": ["group:ops"], "dst": ["tag:prod"], "ip": ["*"] },
		// Uses Dokploy's tags but is not a shape Dokploy writes.
		{ "src": ["tag:dokploy-control"], "dst": ["tag:dokploy-server"], "ip": ["*"] },
	],
	"ssh": [{ "action": "check", "src": ["group:ops"], "dst": ["tag:prod"] }],
}`;

	const withDokploy = `{
	"tagOwners": {
		"tag:prod": ["group:ops"],
		"tag:dokploy-control": [],
		"tag:dokploy-server": [],
	},
	"grants": [
		{ "src": ["group:ops"], "dst": ["tag:prod"], "ip": ["*"] },
		{ "src": ["tag:dokploy-control"], "dst": ["tag:dokploy-server"], "ip": ["tcp:2222", "tcp:4500"] },
		// swarm
		{ "src": ["tag:dokploy-server"], "dst": ["tag:dokploy-server"], "ip": ["udp:4789", "tcp:2377", "tcp:7946", "udp:7946"] },
	],
}`;

	const hujson = (body: string, etag = '"abc123"') => ({
		[`GET ${ACL}|application/hujson`]: { body, headers: { etag } },
	});

	it("plans only its own tags and grants and writes nothing on a dry run", async () => {
		stubFetch(hujson(foreign));
		const plan = await tailscale(context()).ensurePolicy(true);
		expect(plan.create).toEqual([
			"tag tag:dokploy-control",
			"tag tag:dokploy-server",
			"grant tag:dokploy-control to tag:dokploy-server (tcp:22, tcp:4500)",
		]);
		expect(plan.remove).toEqual([]);
		expect(plan.notes).toBeUndefined();
		expect(calls.some((call) => call.method === "POST")).toBe(false);
		expect(calls[0]?.headers.accept).toBe("application/hujson");
	});

	it("writes HuJSON with If-Match and keeps every comment and foreign entry", async () => {
		stubFetch({ ...hujson(foreign), [`POST ${ACL}`]: { body: "" } });
		await tailscale(context()).ensurePolicy(false);
		const post = calls.find((call) => call.method === "POST");
		expect(post?.headers["if-match"]).toBe('"abc123"');
		expect(post?.headers["content-type"]).toBe("application/hujson");
		const written = post?.body as string;
		expect(written).toContain("// Our ops team");
		expect(written).toContain("// production boxes");
		expect(written).toContain("// Uses Dokploy's tags");
		const parsed = parseHujson<{
			tagOwners: Record<string, string[]>;
			grants: unknown[];
			ssh: unknown[];
		}>(written);
		expect(parsed.tagOwners).toEqual({
			"tag:prod": ["group:ops"],
			"tag:dokploy-control": [],
			"tag:dokploy-server": [],
		});
		expect(parsed.grants).toHaveLength(3);
		expect(parsed.grants[2]).toEqual({
			src: ["tag:dokploy-control"],
			dst: ["tag:dokploy-server"],
			ip: ["tcp:22", "tcp:4500"],
		});
		expect(parsed.ssh).toHaveLength(1);
	});

	it("removes only grants it would have written, like an old SSH port or swarm", async () => {
		stubFetch({
			...hujson(withDokploy, '"e2"'),
			[`POST ${ACL}`]: { body: "" },
		});
		const plan = await tailscale(context({ sshPort: 22 })).ensurePolicy(false);
		expect(plan.keep).toContain("tag tag:dokploy-server");
		expect(plan.remove).toEqual([
			"grant tag:dokploy-control to tag:dokploy-server (tcp:2222, tcp:4500)",
			"grant tag:dokploy-server to tag:dokploy-server (udp:4789, tcp:2377, tcp:7946, udp:7946)",
		]);
		expect(plan.create).toEqual([
			"grant tag:dokploy-control to tag:dokploy-server (tcp:22, tcp:4500)",
		]);
		const written = calls.find((call) => call.method === "POST")
			?.body as string;
		const grants = parseHujson<{ grants: { ip: string[] }[] }>(written).grants;
		expect(grants.map((grant) => grant.ip.join(","))).toEqual([
			"*",
			"tcp:22,tcp:4500",
		]);
	});

	it("does nothing when everything is in place", async () => {
		stubFetch(hujson(withDokploy, '"e3"'));
		const plan = await tailscale(
			context({ sshPort: 2222, swarmOverMesh: true }),
		).ensurePolicy(false);
		expect(plan.create).toEqual([]);
		expect(plan.remove).toEqual([]);
		expect(calls).toHaveLength(1);
	});

	it("explains a policy that changed underneath it", async () => {
		stubFetch({
			...hujson(foreign, '"old"'),
			[`POST ${ACL}`]: {
				status: 412,
				body: { message: "precondition failed, invalid old hash" },
			},
		});
		await expect(tailscale(context()).ensurePolicy(false)).rejects.toThrow(
			/changed since it was read/,
		);
	});

	it("finds comments outside strings only", () => {
		expect(hasHujsonComments('{"a": "https://x"}')).toBe(false);
		expect(hasHujsonComments('{"a": "say \\"//\\" here"}')).toBe(false);
		expect(hasHujsonComments('{\n// note\n"a": 1}')).toBe(true);
		expect(hasHujsonComments('{"a": 1 /* note */}')).toBe(true);
	});
});

describe("detecting the tailscale client", () => {
	const status = (suffix: string) =>
		JSON.stringify({
			Self: { DNSName: `web.${suffix}.`, TailscaleIPs: ["100.101.1.2"] },
			CurrentTailnet: { MagicDNSSuffix: suffix },
		});

	it("tells hosted Tailscale from Headscale by the control URL", () => {
		expect(tailscaleFlavor("https://controlplane.tailscale.com", "")).toBe(
			"tailscale",
		);
		expect(tailscaleFlavor("https://login.tailscale.com", "")).toBe(
			"tailscale",
		);
		expect(tailscaleFlavor("https://hs.example.com", "")).toBe("headscale");
	});

	it("falls back to the MagicDNS suffix when prefs are unreadable", () => {
		expect(tailscaleFlavor("", status("tail1234.ts.net"))).toBe("tailscale");
		expect(tailscaleFlavor("", status("mesh.example.com"))).toBe("headscale");
		expect(tailscaleFlavor("", "not json")).toBe("tailscale");
	});

	it("reads the probe output into kind, version and address", () => {
		const output = [
			"kind=tailscale-client",
			"version=1.76.1",
			"control=https://hs.example.com",
			status("mesh.example.com"),
		].join("\n");
		expect(readProbe(output)).toEqual({
			kind: "headscale",
			version: "1.76.1",
			meshIp: "100.101.1.2",
		});
		expect(
			readProbe(
				[
					"kind=tailscale-client",
					"version=1.76.1",
					"control=",
					status("tail1234.ts.net"),
				].join("\n"),
			).kind,
		).toBe("tailscale");
		expect(readProbe("kind=none\n")).toEqual({
			kind: null,
			version: null,
			meshIp: null,
		});
		expect(
			readProbe('kind=netbird\nversion=0.76.3\n{"netbirdIp":"100.97.1.5/16"}'),
		).toEqual({ kind: "netbird", version: "0.76.3", meshIp: "100.97.1.5" });
	});
});
