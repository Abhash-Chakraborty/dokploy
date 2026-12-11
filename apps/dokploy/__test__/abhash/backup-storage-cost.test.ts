import {
	appendSample,
	estimateMonthlyCost,
	GIB,
	storageGrowth,
} from "@dokploy/server/services/abhash/backups/storage";
import { describe, expect, it } from "vitest";

describe("estimateMonthlyCost", () => {
	it("prices binary gigabytes and rounds to cents", () => {
		expect(estimateMonthlyCost(100 * GIB, 0.023)).toBe(2.3);
		expect(estimateMonthlyCost(1.5 * GIB, 0.005)).toBe(0.01);
		expect(estimateMonthlyCost(512 * 1024 ** 2, 6)).toBe(3);
	});

	it("is zero for nothing stored or no price", () => {
		expect(estimateMonthlyCost(0, 0.02)).toBe(0);
		expect(estimateMonthlyCost(10 * GIB, 0)).toBe(0);
		expect(estimateMonthlyCost(Number.NaN, 0.02)).toBe(0);
	});
});

describe("storageGrowth", () => {
	const now = Date.parse("2026-12-31T00:00:00Z");

	it("measures from the oldest sample inside the window", () => {
		const growth = storageGrowth(
			[
				{ at: "2026-11-01T00:00:00Z", bytes: 1 },
				{ at: "2026-12-11T00:00:00Z", bytes: 10 * GIB },
				{ at: "2026-12-21T00:00:00Z", bytes: 12 * GIB },
				{ at: "2026-12-31T00:00:00Z", bytes: 15 * GIB },
			],
			30,
			now,
		);
		expect(growth).toEqual({
			bytes: 5 * GIB,
			spanDays: 20,
			perMonthBytes: Math.round(((5 * GIB) / 20) * 30),
		});
	});

	it("skips samples where the destination was not measured", () => {
		expect(
			storageGrowth(
				[
					{ at: "2026-12-20T00:00:00Z", bytes: undefined },
					{ at: "2026-12-25T00:00:00Z", bytes: 4 },
					{ at: "2026-12-30T00:00:00Z", bytes: 2 },
				],
				30,
				now,
			)?.bytes,
		).toBe(-2);
	});

	it("needs two samples", () => {
		expect(storageGrowth([], 30, now)).toBeNull();
		expect(
			storageGrowth([{ at: "2026-12-30T00:00:00Z", bytes: 5 }], 30, now),
		).toBeNull();
	});
});

describe("appendSample", () => {
	const sample = (at: string) => ({ at, destinations: {}, jobs: {} });

	it("replaces a sample from the same day and keeps the order", () => {
		const result = appendSample(
			[sample("2026-12-01T04:00:00Z"), sample("2026-12-02T04:00:00Z")],
			sample("2026-12-02T18:00:00Z"),
		);
		expect(result.map((entry) => entry.at)).toEqual([
			"2026-12-01T04:00:00Z",
			"2026-12-02T18:00:00Z",
		]);
	});

	it("drops the oldest past the cap", () => {
		const result = appendSample(
			[sample("2026-12-01T00:00:00Z"), sample("2026-12-02T00:00:00Z")],
			sample("2026-12-03T00:00:00Z"),
			2,
		);
		expect(result.map((entry) => entry.at.slice(0, 10))).toEqual([
			"2026-12-02",
			"2026-12-03",
		]);
	});
});
