import {
	buildEdgeConfig,
	type EdgeDomain,
	isMeshAddress,
} from "@dokploy/server/services/abhash/edge/config";
import { pickZone } from "@dokploy/server/services/abhash/edge/dns";
import { baseDomainHost } from "@dokploy/server/services/domain";
import { describe, expect, it } from "vitest";

const domain = (overrides: Partial<EdgeDomain> = {}): EdgeDomain => ({
	host: "shop.example.com",
	path: null,
	https: false,
	uniqueConfigKey: 7,
	certificateType: "none",
	customCertResolver: null,
	customEntrypoint: null,
	enabled: true,
	...overrides,
});

describe("buildEdgeConfig", () => {
	it("routes a plain HTTP domain to the remote server's port 80", () => {
		const config = buildEdgeConfig("shop-abc", [domain()], "100.97.1.2");
		expect(config).toEqual({
			http: {
				routers: {
					"edge-shop-abc-7": {
						rule: "Host(`shop.example.com`)",
						service: "edge-shop-abc-http",
						entryPoints: ["web"],
					},
				},
				services: {
					"edge-shop-abc-http": {
						loadBalancer: {
							servers: [{ url: "http://100.97.1.2:80" }],
							passHostHeader: true,
						},
					},
				},
			},
		});
	});

	it("terminates TLS on the main server and redirects plain HTTP", () => {
		const config = buildEdgeConfig(
			"shop-abc",
			[domain({ https: true, certificateType: "letsencrypt" })],
			"100.97.1.2",
		);
		const routers = config?.http?.routers ?? {};
		expect(routers["edge-shop-abc-7"]).toMatchObject({
			entryPoints: ["web"],
			middlewares: ["redirect-to-https"],
		});
		expect(routers["edge-shop-abc-7-websecure"]).toMatchObject({
			entryPoints: ["websecure"],
			tls: { certResolver: "letsencrypt" },
			service: "edge-shop-abc-https",
		});
		expect(config?.http?.services?.["edge-shop-abc-https"]).toEqual({
			loadBalancer: {
				servers: [{ url: "https://100.97.1.2:443" }],
				passHostHeader: true,
				serversTransport: "edge-shop-abc-transport",
			},
		});
		expect(config?.http?.serversTransports).toEqual({
			"edge-shop-abc-transport": { insecureSkipVerify: true },
		});
		expect(config?.http?.services?.["edge-shop-abc-http"]).toBeUndefined();
	});

	it("uses a custom resolver, or the default certificate for none", () => {
		const config = buildEdgeConfig(
			"app",
			[
				domain({
					https: true,
					certificateType: "custom",
					customCertResolver: "dns",
					uniqueConfigKey: 1,
				}),
				domain({ https: true, certificateType: "none", uniqueConfigKey: 2 }),
			],
			"10.0.0.5",
		);
		const routers = config?.http?.routers ?? {};
		expect(routers["edge-app-1-websecure"]?.tls).toEqual({
			certResolver: "dns",
		});
		expect(routers["edge-app-2-websecure"]?.tls).toEqual({});
	});

	it("keeps the path prefix and converts IDN hosts", () => {
		const config = buildEdgeConfig(
			"app",
			[domain({ host: "тест.рф", path: "/api" })],
			"10.0.0.5",
		);
		expect(config?.http?.routers?.["edge-app-7"]?.rule).toBe(
			"Host(`xn--e1aybc.xn--p1ai`) && PathPrefix(`/api`)",
		);
	});

	it("skips disabled and custom entry point domains", () => {
		expect(
			buildEdgeConfig(
				"app",
				[
					domain({ enabled: false }),
					domain({ customEntrypoint: "mqtt", uniqueConfigKey: 2 }),
				],
				"10.0.0.5",
			),
		).toBeNull();
	});

	it("returns null without domains or a target address", () => {
		expect(buildEdgeConfig("app", [], "10.0.0.5")).toBeNull();
		expect(buildEdgeConfig("app", [domain()], "")).toBeNull();
	});

	it("serves mixed domains from one file with both services", () => {
		const config = buildEdgeConfig(
			"app",
			[
				domain({ uniqueConfigKey: 1 }),
				domain({
					host: "secure.example.com",
					https: true,
					certificateType: "letsencrypt",
					uniqueConfigKey: 2,
				}),
			],
			"10.0.0.5",
		);
		expect(Object.keys(config?.http?.services ?? {}).sort()).toEqual([
			"edge-app-http",
			"edge-app-https",
		]);
		expect(Object.keys(config?.http?.routers ?? {}).sort()).toEqual([
			"edge-app-1",
			"edge-app-2",
			"edge-app-2-websecure",
		]);
	});
});

describe("isMeshAddress", () => {
	it("matches 100.64.0.0/10 only", () => {
		expect(isMeshAddress("100.64.0.1")).toBe(true);
		expect(isMeshAddress("100.97.188.112")).toBe(true);
		expect(isMeshAddress("100.127.255.255")).toBe(true);
		expect(isMeshAddress("100.128.0.1")).toBe(false);
		expect(isMeshAddress("100.63.0.1")).toBe(false);
		expect(isMeshAddress("203.0.113.4")).toBe(false);
		expect(isMeshAddress("fd00::1")).toBe(false);
		expect(isMeshAddress("")).toBe(false);
	});
});

describe("pickZone", () => {
	const zones = [
		{ id: "1", name: "example.com" },
		{ id: "2", name: "apps.example.com" },
		{ id: "3", name: "other.org" },
	];

	it("picks the most specific zone", () => {
		expect(pickZone("shop.apps.example.com", zones)?.id).toBe("2");
		expect(pickZone("www.example.com", zones)?.id).toBe("1");
		expect(pickZone("Example.com.", zones)?.id).toBe("1");
	});

	it("does not match a zone that is only a string suffix", () => {
		expect(pickZone("notexample.com", zones)).toBeNull();
		expect(pickZone("shop.example.net", zones)).toBeNull();
	});
});

describe("baseDomainHost", () => {
	it("prefixes the app name to the base domain", () => {
		expect(baseDomainHost("shop-x1y2z3", "apps.example.com")).toBe(
			"shop-x1y2z3.apps.example.com",
		);
	});

	it("keeps the label valid", () => {
		const host = baseDomainHost(`My_App-${"a".repeat(80)}`, "example.com");
		const [label] = host.split(".");
		expect(label?.length).toBeLessThanOrEqual(63);
		expect(label).toMatch(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/);
	});
});
