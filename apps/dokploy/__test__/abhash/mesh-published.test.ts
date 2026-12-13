import { DEFAULT_MESH_SETTINGS } from "@dokploy/server/db/schema";
import { netbird } from "@dokploy/server/services/abhash/mesh/netbird";
import { matchPublished } from "@dokploy/server/services/abhash/mesh/published";
import { MeshNotOffered } from "@dokploy/server/services/abhash/mesh/types";
import type { ContainerSummary } from "@dokploy/server/services/abhash/previews/targets";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/db", () => ({ db: {} }));

const stubFetch = (
	routes: Record<string, { status?: number; body: unknown }>,
) => {
	const paths: string[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string, init: RequestInit = {}) => {
			const url = new URL(input);
			paths.push(`${init.method ?? "GET"} ${url.pathname}`);
			const reply = routes[`${init.method ?? "GET"} ${url.pathname}`];
			if (!reply) return new Response("not found", { status: 404 });
			return new Response(JSON.stringify(reply.body), {
				status: reply.status ?? 200,
			});
		}),
	);
	return paths;
};

afterEach(() => vi.unstubAllGlobals());

const context = () => ({
	baseUrl: "https://mesh.example.com",
	token: "test-token",
	settings: { ...DEFAULT_MESH_SETTINGS },
});

// Shaped like NetBird's GET /api/reverse-proxies/services (Service schema in its OpenAPI spec).
const services = [
	{
		id: "svc1",
		name: "shop",
		domain: "shop.proxy.example.com",
		mode: "http",
		enabled: true,
		targets: [
			{
				target_id: "peer-1",
				target_type: "peer",
				protocol: "http",
				port: 3000,
				path: "/",
				enabled: true,
			},
		],
		auth: { password_auth: { enabled: false }, bearer_auth: { enabled: true } },
		meta: { created_at: "2026-12-01T10:00:00Z", status: "active" },
	},
	{
		id: "svc2",
		name: "db",
		domain: "db.proxy.example.com",
		mode: "tcp",
		enabled: true,
		targets: [],
		auth: {},
		meta: { created_at: "2026-12-01T10:00:00Z", status: "active" },
	},
];

describe("netbird listProxies", () => {
	it("lists HTTP services with their targets, filling a peer target's address", async () => {
		const paths = stubFetch({
			"GET /api/reverse-proxies/services": { body: services },
			"GET /api/peers": {
				body: [
					{ id: "peer-1", name: "server-1", ip: "100.64.0.7", connected: true },
				],
			},
		});
		const proxies = await netbird(context()).listProxies?.();
		expect(proxies).toEqual([
			{
				id: "svc1",
				domain: "shop.proxy.example.com",
				enabled: true,
				private: false,
				gated: true,
				status: "active",
				targets: [
					{
						type: "peer",
						host: "100.64.0.7",
						port: 3000,
						protocol: "http",
						path: "/",
						enabled: true,
						peerName: "server-1",
					},
				],
			},
		]);
		expect(paths).toEqual([
			"GET /api/reverse-proxies/services",
			"GET /api/peers",
		]);
	});

	it("says the reverse proxy isn't offered on a NetBird without it", async () => {
		stubFetch({});
		await expect(netbird(context()).listProxies?.()).rejects.toBeInstanceOf(
			MeshNotOffered,
		);
	});
});

describe("matchPublished", () => {
	const web: ContainerSummary = {
		Id: "c1",
		State: "running",
		Ports: [
			{ IP: "100.64.0.7", PrivatePort: 3000, PublicPort: 3000, Type: "tcp" },
		],
		NetworkSettings: {
			Networks: { shop_default: { IPAddress: "172.20.0.4" } },
		},
	};
	const proxy = (host: string, port: number) => ({
		id: `${host}:${port}`,
		domain: `${host.replaceAll(".", "-")}-${port}.proxy.example.com`,
		enabled: true,
		private: false,
		gated: false,
		status: "active",
		targets: [
			{ type: "host", host, port, protocol: "http", path: null, enabled: true },
		],
	});

	it("matches a target on the container's network address or its published port", () => {
		const found = matchPublished(
			[
				proxy("172.20.0.4", 3000),
				proxy("100.64.0.7", 3000),
				proxy("172.20.0.9", 3000),
				proxy("100.64.0.7", 8080),
			],
			[web],
			[],
		);
		expect(found.map((entry) => entry.target)).toEqual([
			"172.20.0.4:3000",
			"100.64.0.7:3000",
		]);
		expect(found[0]?.url).toBe("https://172-20-0-4-3000.proxy.example.com/");
	});

	it("matches a wildcard binding only through this host's own address", () => {
		const wildcard: ContainerSummary = {
			...web,
			Ports: [
				{ IP: "0.0.0.0", PrivatePort: 80, PublicPort: 8081, Type: "tcp" },
			],
		};
		expect(
			matchPublished([proxy("100.64.0.7", 8081)], [wildcard], ["100.64.0.7"]),
		).toHaveLength(1);
		expect(
			matchPublished([proxy("100.64.0.8", 8081)], [wildcard], ["100.64.0.7"]),
		).toHaveLength(0);
	});

	it("skips services and targets that are off", () => {
		const off = { ...proxy("172.20.0.4", 3000), enabled: false };
		expect(matchPublished([off], [web], [])).toEqual([]);
	});
});
