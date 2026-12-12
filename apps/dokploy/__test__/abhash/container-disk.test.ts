import { parseContainerDisk } from "@dokploy/server/services/abhash/containers/disk";
import {
	type ContainerDisk,
	containerDiskTotal,
	shortId,
	sumDisk,
} from "@dokploy/server/utils/docker/container-disk";
import { describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/services/abhash/platform-defaults", () => ({
	getPlatformDefaults: async () => ({ helperImage: "alpine:3.20" }),
}));

const MB = 1024 ** 2;

const disk = (overrides: Partial<ContainerDisk> = {}): ContainerDisk => ({
	writableBytes: 1 * MB,
	logBytes: 2 * MB,
	image: { id: "img1", name: "nginx:1.27", bytes: 100 * MB },
	volumes: [],
	...overrides,
});

describe("sumDisk", () => {
	it("adds writable layers, logs and volumes, and keeps images out of the total", () => {
		const totals = containerDiskTotal(
			disk({ volumes: [{ name: "data", bytes: 10 * MB, shared: false }] }),
		);
		expect(totals).toEqual({
			totalBytes: 13 * MB,
			writableBytes: 1 * MB,
			logBytes: 2 * MB,
			volumeBytes: 10 * MB,
			imageBytes: 100 * MB,
			complete: true,
		});
	});

	it("counts a volume or an image two containers share once", () => {
		const shared = { name: "uploads", bytes: 50 * MB, shared: true };
		const totals = sumDisk([
			disk({ volumes: [shared] }),
			disk({
				volumes: [shared, { name: "cache", bytes: 5 * MB, shared: false }],
			}),
		]);
		expect(totals.volumeBytes).toBe(55 * MB);
		expect(totals.writableBytes).toBe(2 * MB);
		expect(totals.logBytes).toBe(4 * MB);
		expect(totals.imageBytes).toBe(100 * MB);
		expect(totals.totalBytes).toBe(61 * MB);
	});

	it("marks the total incomplete when a size is missing", () => {
		expect(sumDisk([disk(), undefined]).complete).toBe(false);
		expect(sumDisk([disk({ logBytes: null })]).complete).toBe(false);
		expect(sumDisk([disk({ volumes: null })]).complete).toBe(false);
		expect(
			sumDisk([disk({ volumes: [{ name: "v", bytes: null, shared: false }] })])
				.complete,
		).toBe(false);
		expect(sumDisk([]).totalBytes).toBe(0);
	});
});

describe("shortId", () => {
	it("drops the sha256 prefix and keeps 12 characters", () => {
		expect(shortId(`sha256:${"ab".repeat(32)}`)).toBe("abababababab");
		expect(shortId("0123456789abcdef")).toBe("0123456789ab");
	});
});

const fullId = (c: string) => c.repeat(64);

const df = JSON.stringify({
	Images: [
		{
			ID: `sha256:${fullId("e")}`,
			Repository: "nginx",
			Tag: "1.27",
			Size: "187.7MB",
		},
		{
			ID: fullId("f").slice(0, 12),
			Repository: "<none>",
			Tag: "<none>",
			Size: "5MB",
		},
	],
	Containers: [
		{ ID: fullId("a").slice(0, 12), Size: "12kB (virtual 187.7MB)" },
		{ ID: fullId("b").slice(0, 12), Size: "0B" },
	],
	Volumes: [
		{ Name: "shop_data", Size: "1.5GB", Links: "2" },
		{ Name: "solo", Size: "N/A", Links: "1" },
	],
	BuildCache: [],
});

const scan = [
	`C|${fullId("a")}|sha256:${fullId("e")}|shop_data,solo,`,
	`C|${fullId("b")}|sha256:${fullId("f")}|shop_data,`,
	`L|1024|/c/${fullId("a")}/${fullId("a")}-json.log`,
	`L|2048|/c/${fullId("a")}/${fullId("a")}-json.log.1`,
	"LOGS-OK",
].join("\n");

describe("parseContainerDisk", () => {
	it("joins df sizes with the per-container scan by short ID", () => {
		const out = parseContainerDisk(df, scan);
		const a = out[fullId("a").slice(0, 12)];
		// Docker prints decimal units.
		expect(a?.writableBytes).toBe(12_000);
		expect(a?.logBytes).toBe(3072);
		expect(a?.image).toEqual({
			id: fullId("e").slice(0, 12),
			name: "nginx:1.27",
			bytes: 187_700_000,
		});
		expect(a?.volumes).toEqual([
			{ name: "shop_data", bytes: 1_500_000_000, shared: true },
			{ name: "solo", bytes: null, shared: false },
		]);

		const b = out[fullId("b").slice(0, 12)];
		expect(b?.writableBytes).toBe(0);
		// The log dir was read and had nothing for this container.
		expect(b?.logBytes).toBe(0);
		expect(b?.image?.name).toBe(fullId("f").slice(0, 12));
	});

	it("leaves log sizes unknown when the helper container couldn't read them", () => {
		const out = parseContainerDisk(df, scan.replace("LOGS-OK", ""));
		expect(out[fullId("a").slice(0, 12)]?.logBytes).toBeNull();
	});

	it("still gives the scan's volumes when df failed", () => {
		const out = parseContainerDisk("", scan);
		const a = out[fullId("a").slice(0, 12)];
		expect(a?.writableBytes).toBeNull();
		expect(a?.volumes?.map((v) => v.name)).toEqual(["shop_data", "solo"]);
		expect(parseContainerDisk("not json", "")).toEqual({});
	});
});

describe("parseContainerDisk edge cases", () => {
	it("lists a volume mounted at two paths once", () => {
		const out = parseContainerDisk(
			df,
			`C|${fullId("a")}|sha256:${fullId("e")}|solo,solo,shop_data,`,
		);
		const a = out[fullId("a").slice(0, 12)];
		expect(a?.volumes?.map((v) => v.name)).toEqual(["solo", "shop_data"]);
		expect(a?.volumes?.[0]?.shared).toBe(false);
	});

	it("keeps volumes unknown when docker inspect gave nothing", () => {
		const out = parseContainerDisk(df, "LOGS-OK");
		const a = out[fullId("a").slice(0, 12)];
		expect(a?.volumes).toBeNull();
		expect(a && sumDisk([a]).complete).toBe(false);
	});
});
