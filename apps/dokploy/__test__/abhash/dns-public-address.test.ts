import { beforeEach, describe, expect, it, vi } from "vitest";

// A server joined over Tailscale is registered with its mesh address.
// Public DNS must point at its public one, or nowhere.
const MESH_IP = "100.121.197.40";
const PUBLIC_IP = "76.13.148.52";

type FakeRecord = {
	id: string;
	type: string;
	name: string;
	content: string;
	ttl: number;
	proxied?: boolean;
};

const state = vi.hoisted(() => ({
	server: null as null | {
		serverId: string;
		name: string;
		ipAddress: string;
		organizationId: string;
	},
	meta: null as null | {
		publicIpv4: string | null;
		publicIpv6: string | null;
		publicIpSource: "detected" | "manual" | null;
		publicIpCheckedAt: Date | null;
	},
	updates: [] as Record<string, unknown>[],
	webServerIp: "203.0.113.10" as string | null,
	localDetected: null as string | null,
	exec: vi.fn(async () => ({ stdout: "", stderr: "" })),
	records: [] as FakeRecord[],
	writes: [] as { method: string; body?: unknown }[],
}));

vi.mock("@dokploy/server/db", () => ({
	db: {
		query: {
			server: { findFirst: vi.fn(async () => state.server) },
			abhashServerMeta: { findFirst: vi.fn(async () => state.meta) },
			applications: {
				findFirst: vi.fn(async () =>
					state.server ? { serverId: state.server.serverId } : null,
				),
			},
			compose: { findFirst: vi.fn(async () => null) },
		},
		insert: () => ({ values: () => ({ onConflictDoNothing: async () => {} }) }),
		update: () => ({
			set: (values: Record<string, unknown>) => ({
				where: async () => {
					state.updates.push(values);
					state.meta = {
						...(state.meta ?? {
							publicIpv4: null,
							publicIpv6: null,
							publicIpSource: null,
							publicIpCheckedAt: null,
						}),
						...values,
					} as typeof state.meta;
				},
			}),
		}),
	},
}));
vi.mock("@dokploy/server/services/web-server-settings", () => ({
	getWebServerSettings: vi.fn(async () => ({ serverIp: state.webServerIp })),
}));
vi.mock("@dokploy/server/services/abhash/edge/index", () => ({
	isEdgeForwarded: vi.fn(async () => false),
}));
vi.mock("@dokploy/server/services/abhash/mesh/service", () => ({
	meshRangesFor: vi.fn(async () => ["10.88.0.0/16"]),
}));
vi.mock("@dokploy/server/services/abhash/ssh/pool", () => ({
	execPooled: state.exec,
}));
vi.mock("@dokploy/server/wss/utils", () => ({
	getPublicIpWithFallback: vi.fn(async () => state.localDetected),
}));
vi.mock("@dokploy/server/services/dns-provider", () => ({
	findDnsProvidersByOrganizationId: vi.fn(async () => [
		{
			dnsProviderId: "p1",
			name: "cloudflare",
			config: { providerType: "cloudflare", apiToken: "t" },
		},
	]),
}));
vi.mock("@dokploy/server/utils/dns", () => ({
	getDnsClient: () => ({
		listZones: async () => [
			{ id: "z1", name: "example.com", accountId: "acc" },
		],
		listRecords: async () => state.records,
		upsertRecord: async (_config: unknown, body: unknown) => {
			state.writes.push({ method: "upsert", body });
		},
		updateRecord: async (
			_config: unknown,
			_zone: string,
			_id: string,
			body: unknown,
		) => {
			state.writes.push({ method: "update", body });
		},
		deleteRecord: async () => {
			state.writes.push({ method: "delete" });
		},
	}),
}));

const {
	ipFamily,
	isPrivateAddress,
	isPublicAddress,
	parsePublicAddressOutput,
	publicTarget,
} = await import("@dokploy/server/services/abhash/dns/public-address");
const { dnsTargetFor, setServerPublicAddress } = await import(
	"@dokploy/server/services/abhash/dns/server-address"
);
const { getHostDnsStatus } = await import(
	"@dokploy/server/services/abhash/dns/host-status"
);
const { ensureDomainDnsRecord, forgetZoneRecords } = await import(
	"@dokploy/server/services/abhash/edge/dns"
);

let seq = 0;
const record = (overrides: Partial<FakeRecord>): FakeRecord => ({
	id: `r${++seq}`,
	type: "A",
	name: "app.example.com",
	content: PUBLIC_IP,
	ttl: 1,
	proxied: false,
	...overrides,
});

beforeEach(() => {
	state.server = {
		serverId: `s${++seq}`,
		name: "clients-prod",
		ipAddress: MESH_IP,
		organizationId: "org-a",
	};
	state.meta = null;
	state.updates = [];
	state.webServerIp = "203.0.113.10";
	state.localDetected = null;
	state.exec.mockReset();
	state.exec.mockResolvedValue({ stdout: "", stderr: "" });
	state.records = [];
	state.writes = [];
	// Records are cached per zone for a short while.
	forgetZoneRecords("p1", "z1");
});

describe("isPrivateAddress", () => {
	it.each([
		"10.1.2.3",
		"10.88.0.5",
		"172.16.0.1",
		"172.31.255.255",
		"192.168.1.10",
		"100.64.0.1",
		MESH_IP,
		"100.127.255.254",
		"127.0.0.1",
		"169.254.1.1",
		"0.0.0.0",
		"::1",
		"::",
		"fc00::1",
		"fd7a:115c:a1e0::1",
		"fe80::1",
		"fe80::1%eth0",
		"::ffff:10.0.0.1",
		"not-an-ip",
		"",
	])("treats %s as not reachable from the internet", (ip) => {
		expect(isPrivateAddress(ip)).toBe(true);
		expect(isPublicAddress(ip)).toBe(false);
	});

	it.each([
		PUBLIC_IP,
		"1.1.1.1",
		"100.63.255.255",
		"100.128.0.1",
		"172.15.0.1",
		"172.32.0.1",
		"2606:4700:4700::1111",
		"2a02:4780:10::1",
		"::ffff:76.13.148.52",
	])("treats %s as public", (ip) => {
		expect(isPrivateAddress(ip)).toBe(false);
		expect(isPublicAddress(ip)).toBe(true);
	});

	it("counts the organization's own mesh ranges as private", () => {
		expect(isPublicAddress("10.88.1.1")).toBe(false);
		expect(isPublicAddress("185.1.2.3", ["185.1.2.0/24"])).toBe(false);
	});

	it("tells IPv4 from IPv6", () => {
		expect(ipFamily(PUBLIC_IP)).toBe(4);
		expect(ipFamily("2a02:4780:10::1")).toBe(6);
		expect(ipFamily("::ffff:1.2.3.4")).toBe(6);
		expect(ipFamily("1.2.3")).toBe(0);
		expect(ipFamily("1:2:3:4:5:6:7:8:9")).toBe(0);
	});
});

describe("publicTarget", () => {
	it("never returns the mesh address it was registered with", () => {
		expect(publicTarget({ registered: MESH_IP })).toEqual({
			ipv4: null,
			ipv6: null,
			source: null,
			privateAddress: MESH_IP,
		});
	});

	it("uses the detected public address behind a mesh one", () => {
		expect(
			publicTarget({
				registered: MESH_IP,
				detected: { ipv4: PUBLIC_IP, ipv6: "2a02:4780:10::1" },
			}),
		).toEqual({
			ipv4: PUBLIC_IP,
			ipv6: "2a02:4780:10::1",
			source: "detected",
			privateAddress: MESH_IP,
		});
	});

	it("prefers a hand-set address, then a public registered one", () => {
		expect(
			publicTarget({
				registered: "198.51.100.1",
				manual: { ipv4: "198.51.100.9" },
				detected: { ipv4: PUBLIC_IP },
			}),
		).toMatchObject({ ipv4: "198.51.100.9", source: "manual" });
		expect(
			publicTarget({
				registered: "198.51.100.1",
				detected: { ipv4: PUBLIC_IP },
			}),
		).toMatchObject({ ipv4: "198.51.100.1", source: "registered" });
	});

	it("skips stored values that are private or of the wrong family", () => {
		expect(
			publicTarget({
				registered: "10.88.0.4",
				manual: { ipv4: "192.168.0.2", ipv6: PUBLIC_IP },
				detected: { ipv4: "100.100.1.1" },
				meshRanges: ["10.88.0.0/16"],
			}),
		).toEqual({
			ipv4: null,
			ipv6: null,
			source: null,
			privateAddress: "10.88.0.4",
		});
	});
});

describe("parsePublicAddressOutput", () => {
	it("prefers the route's source address and drops private ones", () => {
		expect(
			parsePublicAddressOutput(
				`route4=${PUBLIC_IP}\nroute6=fe80::1\nweb4=203.0.113.5\nweb6=2a02:4780:10::1\n`,
			),
		).toEqual({ ipv4: PUBLIC_IP, ipv6: "2a02:4780:10::1" });
	});

	it("falls back to what the echo service saw behind NAT", () => {
		expect(
			parsePublicAddressOutput(
				"route4=172.31.4.5\nroute6=\nweb4=54.1.2.3\nweb6=\n",
			),
		).toEqual({ ipv4: "54.1.2.3", ipv6: null });
	});

	it("returns nothing when only mesh addresses show up", () => {
		expect(
			parsePublicAddressOutput("route4=10.88.0.4\nweb4=100.100.1.1\n", [
				"10.88.0.0/16",
			]),
		).toEqual({ ipv4: null, ipv6: null });
	});
});

describe("dnsTargetFor", () => {
	it("asks a never-checked server for its public address", async () => {
		state.exec.mockResolvedValue({
			stdout: `route4=${PUBLIC_IP}\nroute6=\nweb4=${PUBLIC_IP}\nweb6=\n`,
			stderr: "",
		});
		const target = await dnsTargetFor(state.server?.serverId, "org-a");
		expect(target).toMatchObject({
			ipv4: PUBLIC_IP,
			source: "detected",
			privateAddress: MESH_IP,
			viaMain: false,
		});
		expect(state.meta?.publicIpSource).toBe("detected");
	});

	it("reports unknown instead of the mesh address when detection finds nothing", async () => {
		const target = await dnsTargetFor(state.server?.serverId, "org-a");
		expect(target.ipv4).toBeNull();
		expect(target.privateAddress).toBe(MESH_IP);
		expect(state.meta?.publicIpCheckedAt).toBeInstanceOf(Date);
	});

	it("keeps a hand-set address over detection", async () => {
		await setServerPublicAddress(state.server?.serverId as string, "org-a", {
			ipv4: PUBLIC_IP,
		});
		const target = await dnsTargetFor(state.server?.serverId, "org-a");
		expect(target).toMatchObject({ ipv4: PUBLIC_IP, source: "manual" });
		expect(state.exec).not.toHaveBeenCalled();
	});

	it("refuses a private address typed by hand", async () => {
		await expect(
			setServerPublicAddress(state.server?.serverId as string, "org-a", {
				ipv4: MESH_IP,
			}),
		).rejects.toThrow(/public IPv4/);
	});

	it("uses what the main server detects when its own IP is private", async () => {
		state.webServerIp = "100.80.0.1";
		state.localDetected = "198.51.100.20";
		expect(await dnsTargetFor(null, "org-a")).toMatchObject({
			ipv4: "198.51.100.20",
			viaMain: true,
		});
	});
});

describe("public DNS for a server on the mesh", () => {
	const knownPublic = () => {
		state.meta = {
			publicIpv4: PUBLIC_IP,
			publicIpv6: null,
			publicIpSource: "detected",
			publicIpCheckedAt: new Date(),
		};
	};

	it("compares records with the public address", async () => {
		knownPublic();
		state.records = [record({ content: PUBLIC_IP })];
		const status = await getHostDnsStatus(
			"org-a",
			"app.example.com",
			state.server?.serverId as string,
			{ withRecords: true },
		);
		expect(status?.target).toBe(PUBLIC_IP);
		expect(status?.targetIssue).toBeNull();
		expect(status?.record?.state).toBe("matches");
		expect(status?.copy.value).toBe(PUBLIC_IP);
	});

	it("flags a record that points at the mesh address", async () => {
		knownPublic();
		state.records = [record({ content: MESH_IP })];
		const status = await getHostDnsStatus(
			"org-a",
			"app.example.com",
			state.server?.serverId as string,
			{ withRecords: true },
		);
		expect(status?.record?.state).toBe("elsewhere");
		expect(status?.record?.privateAddresses).toEqual([MESH_IP]);
	});

	it("reads a proxied record's origin from the API", async () => {
		knownPublic();
		state.records = [record({ content: PUBLIC_IP, proxied: true })];
		const status = await getHostDnsStatus(
			"org-a",
			"app.example.com",
			state.server?.serverId as string,
			{ withRecords: true },
		);
		expect(status?.record).toMatchObject({
			state: "matches",
			proxied: true,
			privateAddresses: [],
		});
	});

	it("says the public IP is unknown and offers nothing to copy", async () => {
		state.records = [record({ content: MESH_IP })];
		const status = await getHostDnsStatus(
			"org-a",
			"app.example.com",
			state.server?.serverId as string,
			{ withRecords: true },
		);
		expect(status?.target).toBe("");
		expect(status?.targetIssue).toBe("no-public-ip");
		expect(status?.targetMessage).toMatch(/^Public IP unknown/);
		expect(status?.record?.privateAddresses).toEqual([MESH_IP]);
	});

	it("does not create a record while the public IP is unknown", async () => {
		const result = await ensureDomainDnsRecord("org-a", {
			host: "app.example.com",
			applicationId: "app-1",
		});
		expect(result.ok).toBe(false);
		expect(!result.ok && result.warning).toMatch(/Public IP unknown/);
		expect(state.writes).toEqual([]);
	});

	it("replaces a mesh record with the public address on overwrite", async () => {
		knownPublic();
		state.records = [record({ content: MESH_IP })];
		const result = await ensureDomainDnsRecord(
			"org-a",
			{ host: "app.example.com", applicationId: "app-1" },
			{ overwrite: true },
		);
		expect(result).toMatchObject({ ok: true, ip: PUBLIC_IP, changed: true });
		expect(state.writes).toEqual([
			{
				method: "update",
				body: expect.objectContaining({ type: "A", content: PUBLIC_IP }),
			},
		]);
	});
});
