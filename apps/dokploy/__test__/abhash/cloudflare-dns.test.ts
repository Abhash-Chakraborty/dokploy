import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	providers: [] as unknown[],
	nameservers: {} as Record<string, string[]>,
}));

vi.mock("@dokploy/server/db", () => ({
	db: {
		query: {
			dnsProvider: { findMany: vi.fn(async () => mocks.providers) },
			server: { findFirst: vi.fn(async () => null) },
			applications: { findFirst: vi.fn(async () => null) },
			compose: { findFirst: vi.fn(async () => null) },
		},
	},
}));
vi.mock("@dokploy/server/services/web-server-settings", () => ({
	getWebServerSettings: vi.fn(async () => ({ serverIp: "203.0.113.10" })),
}));
vi.mock("@dokploy/server/services/abhash/edge/index", () => ({
	isEdgeForwarded: vi.fn(async () => false),
}));
vi.mock("node:dns/promises", () => ({
	Resolver: class {
		async resolveNs(name: string) {
			const servers = mocks.nameservers[name];
			if (!servers) {
				throw Object.assign(new Error(`queryNs ENODATA ${name}`), {
					code: "ENODATA",
				});
			}
			return servers;
		}
	},
}));

type FakeRecord = {
	id: string;
	type: string;
	name: string;
	content: string;
	ttl: number;
	proxied?: boolean;
};

const cloudflare = {
	zones: {} as Record<
		string,
		{ id: string; name: string; account: { id: string; name: string } }[]
	>,
	records: {} as Record<string, FakeRecord[]>,
	calls: [] as { method: string; url: string; body?: unknown }[],
};

const ok = (result: unknown) =>
	({
		ok: true,
		status: 200,
		json: async () => ({ success: true, errors: [], result }),
	}) as Response;

const mockFetch = vi.fn(async (url: string, init: RequestInit = {}) => {
	const method = init.method ?? "GET";
	const body = init.body ? JSON.parse(String(init.body)) : undefined;
	cloudflare.calls.push({ method, url, body });
	const token = String(
		(init.headers as Record<string, string>).Authorization,
	).replace("Bearer ", "");
	const path = new URL(url).pathname.replace("/client/v4", "");
	const query = new URL(url).searchParams;
	if (path === "/zones") {
		const zones = cloudflare.zones[token];
		if (!zones) {
			return {
				ok: false,
				status: 403,
				json: async () => ({
					success: false,
					errors: [{ code: 9109, message: "Invalid access token" }],
				}),
			} as Response;
		}
		return ok(query.get("page") === "1" ? zones : []);
	}
	const match = /^\/zones\/([^/]+)\/dns_records(?:\/([^/]+))?$/.exec(path);
	if (match) {
		const [, zoneId, recordId] = match as unknown as [string, string, string?];
		const records = cloudflare.records[zoneId] ?? [];
		if (method === "GET") {
			const name = query.get("name");
			return ok(
				name
					? records.filter(
							(r) => r.name === name && r.type === query.get("type"),
						)
					: query.get("page") === "1"
						? records
						: [],
			);
		}
		if (method === "DELETE") {
			cloudflare.records[zoneId] = records.filter((r) => r.id !== recordId);
			return ok({ id: recordId });
		}
		if (method === "PUT") return ok({ id: recordId });
		if (method === "POST") return ok({ id: "new-record" });
	}
	throw new Error(`unexpected ${method} ${url}`);
});
global.fetch = mockFetch as unknown as typeof fetch;

const {
	classifyHostRecords,
	cloudflareDnsUrl,
	cloudflareTokenUrl,
	relativeRecordName,
} = await import("@dokploy/server/services/abhash/dns/shared");
const { detectNameservers, getHostDnsStatus } = await import(
	"@dokploy/server/services/abhash/dns/host-status"
);
const { ensureDomainDnsRecord, findZoneForHost, removeDomainDnsRecord } =
	await import("@dokploy/server/services/abhash/edge/dns");
const { checkCloudflareToken, cloudflareProviderName } = await import(
	"@dokploy/server/services/abhash/dns/cloudflare-connect"
);

let seq = 0;
const provider = (token: string, name = token) => ({
	dnsProviderId: `p-${token}-${++seq}`,
	name,
	providerType: "cloudflare",
	organizationId: "org-a",
	config: { providerType: "cloudflare", apiToken: token },
});

const record = (overrides: Partial<FakeRecord>): FakeRecord => ({
	id: `r-${++seq}`,
	type: "A",
	name: "app.example.com",
	content: "203.0.113.10",
	ttl: 1,
	proxied: false,
	...overrides,
});

const TARGET = "203.0.113.10";

beforeEach(() => {
	mockFetch.mockClear();
	cloudflare.calls = [];
	cloudflare.zones = {};
	cloudflare.records = {};
	mocks.providers = [];
	mocks.nameservers = {};
});

describe("cloudflareTokenUrl", () => {
	it("opens the token form with zone read and DNS edit picked", () => {
		const url = new URL(cloudflareTokenUrl());
		expect(url.origin + url.pathname).toBe(
			"https://dash.cloudflare.com/profile/api-tokens",
		);
		expect(
			JSON.parse(url.searchParams.get("permissionGroupKeys") ?? ""),
		).toEqual([
			{ key: "zone", type: "read" },
			{ key: "dns", type: "edit" },
		]);
		expect(url.searchParams.get("accountId")).toBe("*");
		expect(url.searchParams.get("zoneId")).toBe("all");
		expect(url.searchParams.get("name")).toBe("Dokploy");
	});

	it("encodes spaces in the name as %20", () => {
		const url = cloudflareTokenUrl("Dokploy prod");
		expect(url).toContain("name=Dokploy%20prod");
		expect(url).not.toContain("+");
	});
});

describe("cloudflareDnsUrl", () => {
	it("links to the zone's records when the account is known", () => {
		expect(cloudflareDnsUrl("acc1", "example.com")).toBe(
			"https://dash.cloudflare.com/acc1/example.com/dns/records",
		);
	});

	it("falls back to the dashboard", () => {
		expect(cloudflareDnsUrl(null, "example.com")).toBe(
			"https://dash.cloudflare.com/",
		);
	});
});

describe("relativeRecordName", () => {
	it("strips the zone and uses @ for the apex", () => {
		expect(relativeRecordName("App.Example.com.", "example.com")).toBe("app");
		expect(relativeRecordName("example.com", "example.com")).toBe("@");
		expect(relativeRecordName("a.b.example.com", null)).toBe("a.b.example.com");
	});
});

describe("classifyHostRecords", () => {
	it("is missing when nothing covers the host", () => {
		const report = classifyHostRecords(
			[record({ name: "other.example.com" })],
			"app.example.com",
			TARGET,
		);
		expect(report.state).toBe("missing");
		expect(report.wildcard).toBeNull();
	});

	it("matches an A record at the target and reports its proxy flag", () => {
		const report = classifyHostRecords(
			[record({ proxied: true })],
			"app.example.com",
			TARGET,
		);
		expect(report.state).toBe("matches");
		expect(report.proxied).toBe(true);
	});

	it("says where a record points when it isn't the target", () => {
		const report = classifyHostRecords(
			[record({ type: "CNAME", content: "old.host.net" })],
			"app.example.com",
			TARGET,
		);
		expect(report.state).toBe("elsewhere");
		expect(report.current.map((r) => r.content)).toEqual(["old.host.net"]);
	});

	it("treats a second A record elsewhere as a mismatch", () => {
		const report = classifyHostRecords(
			[record({}), record({ content: "198.51.100.7" })],
			"app.example.com",
			TARGET,
		);
		expect(report.state).toBe("elsewhere");
		expect(report.match?.content).toBe(TARGET);
	});

	it("skips a host that a wildcard already sends to the target", () => {
		const report = classifyHostRecords(
			[record({ name: "*.example.com" })],
			"app.example.com",
			TARGET,
		);
		expect(report.state).toBe("wildcard");
		expect(report.wildcard?.name).toBe("*.example.com");
	});

	it("uses the closest wildcard and still offers a record when it points elsewhere", () => {
		const report = classifyHostRecords(
			[
				record({ name: "*.example.com" }),
				record({ name: "*.apps.example.com", content: "198.51.100.7" }),
			],
			"shop.apps.example.com",
			TARGET,
		);
		expect(report.state).toBe("missing");
		expect(report.wildcard?.content).toBe("198.51.100.7");
	});

	it("lets an explicit record win over a matching wildcard", () => {
		const report = classifyHostRecords(
			[record({ name: "*.example.com" }), record({ content: "198.51.100.7" })],
			"app.example.com",
			TARGET,
		);
		expect(report.state).toBe("elsewhere");
	});
});

describe("findZoneForHost", () => {
	it("picks the longest matching zone across connected providers", async () => {
		cloudflare.zones = {
			one: [
				{
					id: "z-root",
					name: "example.com",
					account: { id: "a1", name: "One" },
				},
			],
			two: [
				{
					id: "z-apps",
					name: "apps.example.com",
					account: { id: "a2", name: "Two" },
				},
				{
					id: "z-net",
					name: "example.net",
					account: { id: "a2", name: "Two" },
				},
			],
		};
		mocks.providers = [provider("one"), provider("two")];

		const deep = await findZoneForHost("org-a", "shop.apps.example.com");
		expect(deep?.zone.id).toBe("z-apps");
		expect(deep?.provider.name).toBe("two");
		expect(deep?.zone.accountId).toBe("a2");

		const shallow = await findZoneForHost("org-a", "www.example.com");
		expect(shallow?.zone.id).toBe("z-root");

		expect(await findZoneForHost("org-a", "notexample.com")).toBeNull();
	});

	it("ignores a provider whose token stopped working", async () => {
		cloudflare.zones = {
			good: [
				{ id: "z1", name: "example.org", account: { id: "a1", name: "One" } },
			],
		};
		mocks.providers = [provider("revoked"), provider("good")];
		const found = await findZoneForHost("org-a", "app.example.org");
		expect(found?.zone.id).toBe("z1");
	});
});

describe("detectNameservers", () => {
	it("walks up to the apex and recognises Cloudflare", async () => {
		mocks.nameservers = {
			"cf-zone.com": ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com."],
		};
		const result = await detectNameservers("deep.app.cf-zone.com");
		expect(result).toEqual({
			zone: "cf-zone.com",
			servers: ["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"],
			onCloudflare: true,
		});
	});

	it("reports other nameservers as not Cloudflare", async () => {
		mocks.nameservers = { "elsewhere.com": ["ns1.registrar-dns.net"] };
		const result = await detectNameservers("app.elsewhere.com");
		expect(result?.onCloudflare).toBe(false);
	});

	it("returns null when nothing answers", async () => {
		expect(await detectNameservers("app.nowhere-at-all.com")).toBeNull();
	});
});

describe("getHostDnsStatus", () => {
	const connect = (records: FakeRecord[]) => {
		const token = `t${++seq}`;
		cloudflare.zones[token] = [
			{
				id: `z${seq}`,
				name: "status.com",
				account: { id: "acc9", name: "Main" },
			},
		];
		cloudflare.records[`z${seq}`] = records;
		mocks.providers = [provider(token)];
		return `z${seq}`;
	};

	it("reports a missing record with the zone's dashboard link", async () => {
		connect([]);
		const status = await getHostDnsStatus("org-a", "app.status.com", null, {
			withRecords: true,
		});
		expect(status?.target).toBe(TARGET);
		expect(status?.record?.state).toBe("missing");
		expect(status?.zone?.dashboardUrl).toBe(
			"https://dash.cloudflare.com/acc9/status.com/dns/records",
		);
		expect(status?.copy).toEqual({ type: "A", name: "app", value: TARGET });
	});

	it("shows where a record points and whether it is proxied", async () => {
		connect([
			record({
				name: "web.status.com",
				content: "198.51.100.7",
				proxied: true,
			}),
		]);
		const status = await getHostDnsStatus("org-a", "web.status.com", null, {
			withRecords: true,
		});
		expect(status?.record?.state).toBe("elsewhere");
		expect(status?.record?.proxied).toBe(true);
		expect(status?.record?.current).toEqual([
			{ type: "A", content: "198.51.100.7", proxied: true },
		]);
	});

	it("hides records from people who may not read them", async () => {
		connect([record({ name: "web.status.com" })]);
		const status = await getHostDnsStatus("org-a", "web.status.com", null, {
			withRecords: false,
		});
		expect(status?.zone?.zoneName).toBe("status.com");
		expect(status?.record).toBeNull();
	});

	it("checks nameservers when no connected zone matches", async () => {
		connect([]);
		mocks.nameservers = { "unlinked.io": ["kim.ns.cloudflare.com"] };
		const status = await getHostDnsStatus("org-a", "api.unlinked.io", null, {
			withRecords: true,
		});
		expect(status?.zone).toBeNull();
		expect(status?.nameservers?.onCloudflare).toBe(true);
		expect(status?.copy.name).toBe("api");
	});

	it("skips hosts that can't have a record", async () => {
		expect(
			await getHostDnsStatus("org-a", "app.1.2.3.4.sslip.io", null, {
				withRecords: true,
			}),
		).toBeNull();
		expect(
			await getHostDnsStatus("org-a", "*.status.com", null, {
				withRecords: true,
			}),
		).toBeNull();
	});
});

describe("ensureDomainDnsRecord", () => {
	const connect = (records: FakeRecord[]) => {
		const token = `w${++seq}`;
		cloudflare.zones[token] = [
			{ id: `zw${seq}`, name: "write.com", account: { id: "a", name: "A" } },
		];
		cloudflare.records[`zw${seq}`] = records;
		mocks.providers = [provider(token)];
	};
	const writes = () => cloudflare.calls.filter((c) => c.method !== "GET");

	it("creates a missing record with the proxy setting", async () => {
		connect([]);
		const result = await ensureDomainDnsRecord(
			"org-a",
			{ host: "app.write.com" },
			{ proxied: true },
		);
		expect(result).toEqual({
			ok: true,
			zone: "write.com",
			ip: TARGET,
			changed: true,
		});
		expect(writes()).toHaveLength(1);
		expect(writes()[0]?.method).toBe("POST");
		expect(writes()[0]?.body).toMatchObject({
			type: "A",
			name: "app.write.com",
			content: TARGET,
			proxied: true,
		});
	});

	it("leaves a record that points elsewhere unless told to overwrite", async () => {
		connect([record({ name: "app.write.com", content: "198.51.100.7" })]);
		const result = await ensureDomainDnsRecord("org-a", {
			host: "app.write.com",
		});
		expect(result.ok).toBe(false);
		expect(!result.ok && result.warning).toContain("198.51.100.7");
		expect(writes()).toHaveLength(0);
	});

	it("overwrites it when asked, keeping its proxy flag", async () => {
		const existing = record({
			name: "app.write.com",
			content: "198.51.100.7",
			proxied: true,
		});
		connect([existing]);
		const result = await ensureDomainDnsRecord(
			"org-a",
			{ host: "app.write.com" },
			{ overwrite: true },
		);
		expect(result).toMatchObject({ ok: true, changed: true });
		expect(writes()).toHaveLength(1);
		expect(writes()[0]?.method).toBe("PUT");
		expect(writes()[0]?.url).toContain(existing.id);
		expect(writes()[0]?.body).toMatchObject({ content: TARGET, proxied: true });
	});

	it("replaces a CNAME with an A record on overwrite", async () => {
		const cname = record({
			name: "app.write.com",
			type: "CNAME",
			content: "old.host.net",
		});
		connect([cname]);
		await ensureDomainDnsRecord(
			"org-a",
			{ host: "app.write.com" },
			{ overwrite: true },
		);
		expect(writes().map((c) => c.method)).toEqual(["DELETE", "POST"]);
	});

	it("keeps a record elsewhere when the replace check says no", async () => {
		connect([record({ name: "app.write.com", content: "198.51.100.7" })]);
		const asked: unknown[] = [];
		const result = await ensureDomainDnsRecord(
			"org-a",
			{ host: "app.write.com" },
			{
				overwrite: true,
				mayReplace: async (current) => {
					asked.push(current);
					return false;
				},
			},
		);
		expect(result.ok).toBe(false);
		expect(!result.ok && result.warning).toMatch(/isn't one of this/);
		expect(asked).toHaveLength(1);
		expect(writes()).toHaveLength(0);
	});

	it("does nothing when a wildcard already covers the host", async () => {
		connect([record({ name: "*.write.com" })]);
		const result = await ensureDomainDnsRecord("org-a", {
			host: "app.write.com",
		});
		expect(result).toMatchObject({ ok: true, changed: false });
		expect(writes()).toHaveLength(0);
	});
});

describe("removeDomainDnsRecord", () => {
	const connect = (records: FakeRecord[]) => {
		const token = `d${++seq}`;
		cloudflare.zones[token] = [
			{ id: `zd${seq}`, name: "write.com", account: { id: "a", name: "A" } },
		];
		cloudflare.records[`zd${seq}`] = records;
		mocks.providers = [provider(token)];
	};
	const deletes = () => cloudflare.calls.filter((c) => c.method === "DELETE");

	it("removes the record that points the host at its server", async () => {
		const mine = record({ name: "app.write.com" });
		connect([mine, record({ name: "other.write.com" })]);
		const result = await removeDomainDnsRecord("org-a", {
			host: "app.write.com",
		});
		expect(result).toEqual({ ok: true, zone: "write.com", removed: 1 });
		expect(deletes()).toHaveLength(1);
		expect(deletes()[0]?.url).toContain(mine.id);
	});

	it("never touches a record that points somewhere else", async () => {
		connect([record({ name: "app.write.com", content: "198.51.100.7" })]);
		const result = await removeDomainDnsRecord("org-a", {
			host: "app.write.com",
		});
		expect(result.ok).toBe(false);
		expect(deletes()).toHaveLength(0);
	});
});

describe("connecting Cloudflare", () => {
	it("counts the zones a token reaches", async () => {
		cloudflare.zones = {
			fresh: [
				{ id: "1", name: "b.com", account: { id: "acc", name: "Acme Inc" } },
				{ id: "2", name: "a.com", account: { id: "acc", name: "Acme Inc" } },
			],
		};
		expect(await checkCloudflareToken("fresh")).toEqual({
			zoneCount: 2,
			zones: ["a.com", "b.com"],
			accounts: [{ id: "acc", name: "Acme Inc" }],
		});
	});

	it("rejects a token Cloudflare refuses", async () => {
		await expect(checkCloudflareToken("bad")).rejects.toThrow(
			/Invalid access token/,
		);
	});

	it("names the provider after the account without clashing", () => {
		expect(cloudflareProviderName("Acme Inc", [])).toBe("cloudflare-acme-inc");
		expect(
			cloudflareProviderName("Acme Inc", [
				"cloudflare-acme-inc",
				"cloudflare-acme-inc-2",
			]),
		).toBe("cloudflare-acme-inc-3");
		expect(cloudflareProviderName(undefined, ["cloudflare"])).toBe(
			"cloudflare-2",
		);
	});
});
