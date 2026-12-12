import { meshAdvisories } from "@dokploy/server/services/abhash/mesh/advisories";
import type {
	MeshDevice,
	MeshKey,
	MeshRoute,
	MeshRule,
} from "@dokploy/server/services/abhash/mesh/types";
import { describe, expect, it } from "vitest";

const now = new Date("2026-12-12T12:00:00Z");
const device = (over: Partial<MeshDevice>): MeshDevice => ({
	id: "d1",
	name: "laptop",
	ip: "100.97.0.2",
	connected: true,
	groups: [],
	tags: [],
	pending: false,
	expiryDisabled: true,
	...over,
});
const rule = (over: Partial<MeshRule>): MeshRule => ({
	id: "r1",
	name: "Default",
	enabled: true,
	sources: ["All"],
	destinations: ["All"],
	ports: ["all:*"],
	action: "accept",
	...over,
});
const route = (over: Partial<MeshRoute>): MeshRoute => ({
	id: "x1",
	network: "0.0.0.0/0",
	enabled: true,
	deviceId: "srv",
	deviceName: "abhash-arm",
	exitNode: true,
	pending: false,
	...over,
});
const key = (over: Partial<MeshKey>): MeshKey => ({
	id: "k1",
	name: "ci",
	reusable: true,
	valid: true,
	assigns: [],
	...over,
});
const run = (over: Partial<Parameters<typeof meshAdvisories>[0]>) =>
	meshAdvisories({
		devices: [],
		rules: [],
		routes: [],
		keys: [],
		serverPeerIds: [],
		controlPeerId: null,
		now,
		...over,
	});
const ids = (list: ReturnType<typeof meshAdvisories>) => list.map((a) => a.id);

describe("meshAdvisories", () => {
	it("says nothing about a tidy network", () => {
		expect(
			run({
				devices: [device({})],
				rules: [rule({ sources: ["developers"], ports: ["tcp:22"] })],
				keys: [key({ reusable: false })],
			}),
		).toEqual([]);
	});

	it("flags an everyone-to-everything rule on NetBird and Tailscale", () => {
		expect(ids(run({ rules: [rule({})] }))).toEqual(["allow-all"]);
		expect(
			ids(
				run({
					rules: [
						rule({ sources: ["*"], destinations: ["*"], ports: ["any:*"] }),
					],
				}),
			),
		).toEqual(["allow-all"]);
		expect(run({ rules: [rule({ enabled: false })] })).toEqual([]);
		expect(run({ rules: [rule({ ports: ["tcp:443"] })] })).toEqual([]);
	});

	it("flags servers whose key can expire", () => {
		const out = run({
			devices: [device({ id: "srv", name: "web-1", expiryDisabled: false })],
			serverPeerIds: ["srv"],
		});
		expect(ids(out)).toEqual(["server-expiry"]);
		expect(out[0]?.names).toEqual(["web-1"]);
		expect(run({ devices: [device({ expiryDisabled: false })] })).toEqual([]);
	});

	it("warns harder when Dokploy's own machine is an exit node", () => {
		expect(run({ routes: [route({})], serverPeerIds: ["srv"] })[0]?.level).toBe(
			"info",
		);
		expect(run({ routes: [route({})], controlPeerId: "srv" })[0]?.level).toBe(
			"warning",
		);
		expect(
			run({ routes: [route({ deviceId: "phone" })], serverPeerIds: ["srv"] }),
		).toEqual([]);
	});

	it("flags reusable keys that never expire or last over 30 days", () => {
		expect(ids(run({ keys: [key({})] }))).toEqual(["long-keys"]);
		expect(
			ids(run({ keys: [key({ expiresAt: "2027-06-01T00:00:00Z" })] })),
		).toEqual(["long-keys"]);
		expect(run({ keys: [key({ expiresAt: "2026-12-20T00:00:00Z" })] })).toEqual(
			[],
		);
		expect(run({ keys: [key({ revoked: true })] })).toEqual([]);
	});

	it("lists stale devices and old clients as notes after warnings", () => {
		const out = run({
			rules: [rule({})],
			devices: [
				device({ id: "a", version: "0.80.1" }),
				device({
					id: "b",
					name: "old",
					version: "0.70.0",
					connected: false,
					lastSeen: "2026-10-01T00:00:00Z",
				}),
			],
		});
		expect(ids(out)).toEqual(["allow-all", "stale-devices", "old-clients"]);
	});

	it("skips lists the provider couldn't read", () => {
		expect(
			run({ devices: null, rules: null, routes: null, keys: null }),
		).toEqual([]);
	});
});
