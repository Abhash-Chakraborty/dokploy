import {
	type ContainerSummary,
	containerTargets,
	describeUnreachable,
	discoverTargets,
	domainTargets,
	hostsInRule,
	labelDomains,
	pickNetwork,
	serviceNameOf,
} from "@dokploy/server/services/abhash/previews/targets";
import { describe, expect, it, vi } from "vitest";

// Shapes follow `docker ps` on the production host: a compose project whose
// web container publishes on the NetBird address next to its db and redis.
const composeContainer = (
	service: string,
	ip: string,
	ports: ContainerSummary["Ports"],
	project = "shop-r2dyu4",
): ContainerSummary => ({
	Id: `${project}-${service}`,
	Names: [`/${project}-${service}-1`],
	State: "running",
	Labels: {
		"com.docker.compose.project": project,
		"com.docker.compose.service": service,
	},
	Ports: ports,
	NetworkSettings: {
		Networks: { [`${project}_default`]: { IPAddress: ip, NetworkID: "n1" } },
	},
});

const web = composeContainer("web", "172.20.0.4", [
	{ IP: "100.97.188.112", PrivatePort: 3000, PublicPort: 3000, Type: "tcp" },
]);
const db = composeContainer("db", "172.20.0.2", [
	{ PrivatePort: 5432, Type: "tcp" },
]);
const redis = composeContainer("redis", "172.20.0.3", [
	{ PrivatePort: 6379, Type: "tcp" },
]);

const swarmTask = (
	appName: string,
	ports: ContainerSummary["Ports"],
): ContainerSummary => ({
	Id: `${appName}-task`,
	Names: [`/${appName}.1.abc`],
	State: "running",
	Labels: { "com.docker.swarm.service.name": appName },
	Ports: ports,
	NetworkSettings: {
		Networks: {
			"dokploy-network": { IPAddress: "10.0.1.23", NetworkID: "ov1" },
		},
	},
});

describe("domainTargets", () => {
	it("puts https first, applies the settings path and skips disabled domains", () => {
		const targets = domainTargets(
			[
				{ host: "plain.example.com", https: false, path: "/" },
				{ host: "shop.example.com", https: true, path: "/store" },
				{ host: "off.example.com", https: true, path: "/", enabled: false },
			],
			"/",
		);
		expect(targets.map((t) => t.url)).toEqual([
			"https://shop.example.com/store",
			"http://plain.example.com/",
		]);
		expect(
			domainTargets(
				[{ host: "shop.example.com", https: true, path: "/store" }],
				"/admin",
			)[0]?.url,
		).toBe("https://shop.example.com/admin");
	});
});

describe("containerTargets", () => {
	it("prefers the web container and skips databases", () => {
		const targets = containerTargets([db, redis, web], { path: "/" });
		expect(targets).toEqual([
			{
				url: "http://172.20.0.4:3000/",
				label: "web:3000",
				source: "container",
				network: "shop-r2dyu4_default",
				port: 3000,
			},
			{
				url: "http://100.97.188.112:3000/",
				label: "http://100.97.188.112:3000/",
				source: "host-port",
				port: 3000,
			},
		]);
	});

	it("ranks a hinted container over a web-named one, and web ports over others", () => {
		const api = composeContainer("api", "172.20.0.5", [
			{ PrivatePort: 7000, Type: "tcp" },
		]);
		const docs = composeContainer("docs", "172.20.0.6", [
			{ PrivatePort: 8080, Type: "tcp" },
		]);
		const frontend = composeContainer("frontend", "172.20.0.7", [
			{ PrivatePort: 5173, Type: "tcp" },
		]);
		const labels = (hints?: { port: number; serviceName?: string }[]) =>
			containerTargets([api, docs, frontend], { path: "/", hints }).map(
				(t) => t.label,
			);
		expect(labels()).toEqual(["frontend:5173", "docs:8080", "api:7000"]);
		expect(labels([{ port: 7000, serviceName: "api" }])).toEqual([
			"api:7000",
			"frontend:5173",
			"docs:8080",
		]);
	});

	it("orders a container's ports by how likely they serve the page", () => {
		const minio = composeContainer("minio", "172.20.0.8", [
			{ PrivatePort: 9001, Type: "tcp" },
			{ PrivatePort: 9000, Type: "tcp" },
			{ PrivatePort: 22, Type: "tcp" },
			{ PrivatePort: 53, Type: "udp" },
		]);
		expect(containerTargets([minio], { path: "/" }).map((t) => t.port)).toEqual(
			[9000, 9001],
		);
	});

	it("guesses common ports for a lone container that declares none", () => {
		const bare = composeContainer("site", "172.20.0.9", []);
		expect(containerTargets([bare], { path: "/" }).map((t) => t.label)).toEqual(
			["site:80", "site:3000", "site:8080"],
		);
		const worker = composeContainer("worker", "172.20.0.10", []);
		expect(
			containerTargets([web, worker], { path: "/" }).map((t) => t.label),
		).not.toContain("worker:80");
	});

	it("uses https on 443, keeps the path, and reaches wildcard bindings through the host gateway", () => {
		const proxy = composeContainer("caddy", "172.20.0.11", [
			{ IP: "0.0.0.0", PrivatePort: 443, PublicPort: 8443, Type: "tcp" },
			{ IP: "::", PrivatePort: 443, PublicPort: 8443, Type: "tcp" },
			{ IP: "127.0.0.1", PrivatePort: 80, PublicPort: 8081, Type: "tcp" },
		]);
		const targets = containerTargets([proxy], { path: "/admin" });
		expect(targets.map((t) => [t.url, t.label])).toEqual([
			["http://172.20.0.11:80/admin", "caddy:80/admin"],
			["https://172.20.0.11:443/admin", "caddy:443/admin"],
			["https://host.docker.internal:8443/admin", "host:8443/admin"],
		]);
	});

	it("skips containers that are not running or have no usable network", () => {
		const stopped = { ...web, State: "exited" };
		const hostMode: ContainerSummary = {
			...web,
			Ports: [{ PrivatePort: 3000, Type: "tcp" }],
			NetworkSettings: { Networks: { host: { IPAddress: "" } } },
		};
		expect(containerTargets([stopped], { path: "/" })).toEqual([]);
		expect(containerTargets([hostMode], { path: "/" })).toEqual([]);
	});

	it("keeps only the newest container of a service", () => {
		const old = { ...web, Id: "old", Created: 100 };
		const fresh = {
			...web,
			Id: "new",
			Created: 200,
			NetworkSettings: {
				Networks: { "shop-r2dyu4_default": { IPAddress: "172.20.0.40" } },
			},
		};
		const internal = containerTargets([fresh, old], { path: "/" }).filter(
			(t) => t.source === "container",
		);
		expect(internal.map((t) => t.url)).toEqual(["http://172.20.0.40:3000/"]);
	});

	it("names stack and swarm containers by their service", () => {
		const stackTask: ContainerSummary = {
			Id: "s1",
			Labels: {
				"com.docker.swarm.service.name": "shop-abc_web",
				"com.docker.stack.namespace": "shop-abc",
			},
		};
		expect(serviceNameOf(stackTask)).toBe("web");
		expect(serviceNameOf(swarmTask("app-blue-x1", []))).toBe("app-blue-x1");
	});
});

describe("pickNetwork", () => {
	it("prefers the project network over dokploy-network", () => {
		const both: ContainerSummary = {
			Id: "c",
			NetworkSettings: {
				Networks: {
					"dokploy-network": { IPAddress: "10.0.1.9" },
					shop_default: { IPAddress: "172.21.0.3" },
				},
			},
		};
		expect(pickNetwork(both)).toEqual({
			name: "shop_default",
			ip: "172.21.0.3",
		});
	});
});

describe("discoverTargets", () => {
	it("lists an application's swarm tasks and uses its configured ports", async () => {
		const client = {
			listContainers: vi.fn(async () => [swarmTask("app-blue-x1", [])]),
		};
		const { targets } = await discoverTargets(
			{
				kind: "application",
				appName: "app-blue-x1",
				domains: [],
				hints: [{ port: 8000 }],
			},
			{ path: "/", remote: false, client },
		);
		expect(client.listContainers).toHaveBeenCalledWith({
			filters: JSON.stringify({
				label: ["com.docker.swarm.service.name=app-blue-x1"],
				status: ["running"],
			}),
		});
		expect(targets).toEqual([
			{
				url: "http://10.0.1.23:8000/",
				label: "app-blue-x1:8000",
				source: "container",
				network: "dokploy-network",
				port: 8000,
			},
		]);
	});

	it("looks for compose and stack labels and merges what it finds", async () => {
		const client = {
			listContainers: vi.fn(async ({ filters }: { filters: string }) =>
				filters.includes("com.docker.compose.project") ? [web, db] : [web],
			),
		};
		const { targets, containers } = await discoverTargets(
			{ kind: "compose", appName: "shop-r2dyu4", domains: [] },
			{ path: "/", remote: false, client },
		);
		expect(client.listContainers).toHaveBeenCalledTimes(2);
		expect(containers).toBe(2);
		expect(targets[0]?.label).toBe("web:3000");
	});

	it("puts open domains first and forward-auth domains after the containers", async () => {
		const client = { listContainers: vi.fn(async () => [web]) };
		const { targets } = await discoverTargets(
			{
				kind: "compose",
				appName: "shop-r2dyu4",
				domains: [
					{
						host: "login.example.com",
						https: true,
						path: "/",
						forwardAuthEnabled: true,
					},
					{ host: "shop.example.com", https: true, path: "/" },
				],
			},
			{ path: "/", remote: false, client },
		);
		expect(targets.map((t) => t.source)).toEqual([
			"domain",
			"container",
			"host-port",
			"domain",
		]);
		expect(targets[3]?.url).toBe("https://login.example.com/");
	});

	it("never asks the local Docker about services on remote servers", async () => {
		const client = { listContainers: vi.fn(async () => [web]) };
		const { targets } = await discoverTargets(
			{ kind: "compose", appName: "shop-r2dyu4", domains: [] },
			{ path: "/", remote: true, client },
		);
		expect(client.listContainers).not.toHaveBeenCalled();
		expect(targets).toEqual([]);
	});
});

describe("labelDomains", () => {
	const dashboard = (labels: Record<string, string>): ContainerSummary => ({
		...composeContainer("dashboard", "172.21.0.2", [
			{ PrivatePort: 80, Type: "tcp" },
		]),
		Labels: {
			"com.docker.compose.project": "mesh-s30km3",
			"com.docker.compose.service": "dashboard",
			...labels,
		},
	});

	it("reads hosts from Traefik rules, preferring the https router", () => {
		const domains = labelDomains([
			dashboard({
				"traefik.enable": "true",
				"traefik.http.routers.mesh-http.rule": "Host(`mesh.example.com`)",
				"traefik.http.routers.mesh-http.entrypoints": "web",
				"traefik.http.routers.mesh.rule":
					"Host(`mesh.example.com`) && PathPrefix(`/`)",
				"traefik.http.routers.mesh.entrypoints": "websecure",
			}),
		]);
		expect(domains).toEqual([
			{
				host: "mesh.example.com",
				https: true,
				path: "/",
				forwardAuthEnabled: false,
			},
		]);
	});

	it("prefers the router for the whole site over API paths on the same host", () => {
		const server: ContainerSummary = {
			...dashboard({
				"traefik.enable": "true",
				"traefik.http.routers.backend.rule":
					"Host(`mesh.example.com`) && (PathPrefix(`/relay`) || PathPrefix(`/api`))",
				"traefik.http.routers.backend.tls": "true",
			}),
			Id: "server",
		};
		const domains = labelDomains([
			server,
			dashboard({
				"traefik.enable": "true",
				"traefik.http.routers.ui.rule":
					"Host(`mesh.example.com`) && PathPrefix(`/`)",
				"traefik.http.routers.ui.tls": "true",
			}),
		]);
		expect(domains).toEqual([
			expect.objectContaining({ host: "mesh.example.com", path: "/" }),
		]);
	});

	it("skips containers with Traefik off and marks auth middlewares as gated", () => {
		expect(
			labelDomains([
				dashboard({
					"traefik.enable": "false",
					"traefik.http.routers.a.rule": "Host(`a.example.com`)",
				}),
			]),
		).toEqual([]);
		expect(
			labelDomains([
				dashboard({
					"traefik.http.routers.b.rule": "Host(`b.example.com`)",
					"traefik.http.routers.b.tls.certresolver": "letsencrypt",
					"traefik.http.routers.b.middlewares": "sso-forwardauth@file",
				}),
			]),
		).toEqual([
			expect.objectContaining({
				host: "b.example.com",
				https: true,
				forwardAuthEnabled: true,
			}),
		]);
	});

	it("reads several hosts from one rule and ignores regex hosts", () => {
		expect(hostsInRule("Host(`a.example.com`, `b.example.com`)")).toEqual({
			hosts: ["a.example.com", "b.example.com"],
			path: null,
		});
		expect(hostsInRule("HostRegexp(`{sub:[a-z]+}.example.com`)").hosts).toEqual(
			[],
		);
	});

	it("previews a service routed by its own labels at its domain before its container", async () => {
		const client = {
			listContainers: vi.fn(async () => [
				dashboard({
					"traefik.http.routers.mesh.rule": "Host(`mesh.example.com`)",
					"traefik.http.routers.mesh.entrypoints": "websecure",
				}),
			]),
		};
		const { targets } = await discoverTargets(
			{ kind: "compose", appName: "mesh-s30km3", domains: [] },
			{ path: "/", remote: false, client },
		);
		expect(targets[0]).toMatchObject({
			url: "https://mesh.example.com/",
			source: "domain",
		});
		expect(targets[1]).toMatchObject({ source: "container" });
	});
});

describe("describeUnreachable", () => {
	it("names the hosts and ports that were tried", () => {
		expect(
			describeUnreachable(
				containerTargets(
					[
						web,
						composeContainer("app", "172.20.0.12", [
							{ PrivatePort: 8080, Type: "tcp" },
						]),
					],
					{ path: "/" },
				),
			),
		).toBe("Nothing answered over HTTP on ports 3000, 8080");
		expect(
			describeUnreachable([
				{ url: "https://shop.example.com/", label: "x", source: "domain" },
				{
					url: "http://172.20.0.4:3000/",
					label: "web:3000",
					source: "container",
					port: 3000,
				},
			]),
		).toBe("Nothing answered at shop.example.com or over HTTP on port 3000");
	});
});
