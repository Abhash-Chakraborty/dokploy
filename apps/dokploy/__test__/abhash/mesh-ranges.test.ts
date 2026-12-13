import { isMeshAddress } from "@dokploy/server/services/abhash/edge/config";
import {
	inRanges,
	membershipRange,
	providerRange,
	rangeFromIp,
	validateMeshRange,
} from "@dokploy/server/services/abhash/mesh/ranges";
import { assertSafeBaseUrl } from "@dokploy/server/services/abhash/mesh/types";
import { describe, expect, it } from "vitest";

const settings = (networkRange?: string) => ({
	groupPrefix: "dokploy",
	manageDns: false,
	sshPort: 22,
	swarmOverMesh: false,
	...(networkRange ? { networkRange } : {}),
});

describe("validateMeshRange", () => {
	it("accepts private and CGNAT ranges of /28 or wider", () => {
		expect(validateMeshRange("10.88.0.0/16")).toBe("10.88.0.0/16");
		expect(validateMeshRange("100.64.0.0/10")).toBe("100.64.0.0/10");
		expect(validateMeshRange("172.20.0.0/16")).toBe("172.20.0.0/16");
		expect(validateMeshRange("192.168.50.0/24")).toBe("192.168.50.0/24");
		expect(validateMeshRange("10.0.0.0/8")).toBe("10.0.0.0/8");
		expect(validateMeshRange("10.1.2.16/28")).toBe("10.1.2.16/28");
	});

	it("normalises a range to its network address", () => {
		expect(validateMeshRange("10.88.5.7/16")).toBe("10.88.0.0/16");
		expect(validateMeshRange(" 100.100.1.1/10 ")).toBe("100.64.0.0/10");
	});

	it("refuses anything that would widen rules to the internet", () => {
		for (const value of [
			"0.0.0.0/0",
			"0.0.0.0/1",
			"8.8.8.0/24",
			"100.0.0.0/8",
			"10.0.0.0/7",
			"172.0.0.0/8",
			"203.0.113.0/24",
		]) {
			expect(validateMeshRange(value), value).toBeNull();
		}
	});

	it("refuses ranges narrower than /28, IPv6, bare addresses and junk", () => {
		for (const value of [
			"10.0.0.0/29",
			"10.0.0.1/32",
			"10.0.0.1",
			"fd7a:115c:a1e0::/48",
			"any",
			"",
			"10.0.0.0/16; rm -rf /",
			"10.0.0.0/33",
			"999.1.1.1/8",
		]) {
			expect(validateMeshRange(value), value).toBeNull();
		}
		expect(validateMeshRange(null)).toBeNull();
		expect(validateMeshRange(undefined)).toBeNull();
	});
});

describe("providerRange", () => {
	it("is always CGNAT for Tailscale, whatever the settings say", () => {
		expect(
			providerRange({ kind: "tailscale", settings: settings("10.88.0.0/16") }),
		).toBe("100.64.0.0/10");
	});

	it("uses NetBird's custom range", () => {
		expect(
			providerRange({ kind: "netbird", settings: settings("10.88.0.0/16") }),
		).toBe("10.88.0.0/16");
	});

	it("falls back to the /16 of a known NetBird peer, then CGNAT", () => {
		expect(
			providerRange({ kind: "netbird", settings: settings() }, [
				null,
				"10.88.3.4",
			]),
		).toBe("10.88.0.0/16");
		expect(
			providerRange({ kind: "netbird", settings: settings() }, ["100.90.1.2"]),
		).toBe("100.64.0.0/10");
		expect(providerRange({ kind: "netbird", settings: settings() })).toBe(
			"100.64.0.0/10",
		);
	});

	it("ignores a stored range that is public or too wide", () => {
		expect(
			providerRange({ kind: "netbird", settings: settings("0.0.0.0/0") }, [
				"10.88.0.9",
			]),
		).toBe("10.88.0.0/16");
		expect(
			providerRange({ kind: "headscale", settings: settings("8.8.0.0/16") }),
		).toBe("100.64.0.0/10");
	});

	it("uses Headscale's configured prefix, default CGNAT", () => {
		expect(
			providerRange({ kind: "headscale", settings: settings("10.20.0.0/16") }),
		).toBe("10.20.0.0/16");
		expect(providerRange({ kind: "headscale", settings: null })).toBe(
			"100.64.0.0/10",
		);
	});
});

describe("membershipRange", () => {
	it("gives the network's range when it holds the server's address", () => {
		expect(
			membershipRange(
				{ kind: "netbird", settings: settings("10.88.0.0/16") },
				"10.88.0.5",
			),
		).toBe("10.88.0.0/16");
		expect(
			membershipRange({ kind: "tailscale", settings: null }, "100.97.3.4"),
		).toBe("100.64.0.0/10");
	});

	it("falls back to what the address suggests, as before", () => {
		expect(
			membershipRange(
				{ kind: "netbird", settings: settings("10.88.0.0/16") },
				"10.77.1.1",
			),
		).toBe("10.77.0.0/16");
		expect(
			membershipRange({ kind: "netbird", settings: null }, null),
		).toBeNull();
	});

	it("never turns a public address into a range", () => {
		expect(rangeFromIp("203.0.113.9")).toBeNull();
		expect(
			membershipRange({ kind: "headscale", settings: null }, "203.0.113.9"),
		).toBe("100.64.0.0/10");
	});
});

describe("org-aware mesh address checks", () => {
	it("keeps the CGNAT check with no ranges", () => {
		expect(isMeshAddress("100.70.0.1")).toBe(true);
		expect(isMeshAddress("10.88.0.1")).toBe(false);
	});

	it("adds the organization's ranges", () => {
		expect(isMeshAddress("10.88.0.1", ["10.88.0.0/16"])).toBe(true);
		expect(isMeshAddress("10.89.0.1", ["10.88.0.0/16"])).toBe(false);
		expect(isMeshAddress("100.70.0.1", ["10.88.0.0/16"])).toBe(true);
		expect(inRanges(["10.88.0.0/16"], "10.88.200.1")).toBe(true);
		expect(inRanges(["10.88.0.0/16"], "fd00::1")).toBe(false);
	});
});

describe("provider API URLs", () => {
	it("allows https anywhere", () => {
		expect(() =>
			assertSafeBaseUrl("https://netbird.example.com"),
		).not.toThrow();
	});

	it("allows plain http only to local addresses", () => {
		for (const url of [
			"http://127.0.0.1:33073",
			"http://localhost:8080",
			"http://10.0.0.5",
			"http://netbird-management:33073",
		]) {
			expect(() => assertSafeBaseUrl(url), url).not.toThrow();
		}
	});

	it("refuses plain http to a public host, and other schemes", () => {
		for (const url of [
			"http://netbird.example.com",
			"http://203.0.113.4",
			"ftp://10.0.0.5",
			"not a url",
		]) {
			expect(() => assertSafeBaseUrl(url), url).toThrow();
		}
	});
});
