import {
	isoWeekKey,
	parseRcloneTimed,
	selectGfsKeep,
} from "@dokploy/server/services/abhash/backups/retention";
import { describe, expect, it } from "vitest";

const at = (iso: string) => ({ name: iso, time: new Date(iso) });

const tiers = (
	value: Partial<{
		last: number;
		daily: number;
		weekly: number;
		monthly: number;
	}>,
) => ({ last: 0, daily: 0, weekly: 0, monthly: 0, ...value });

const kept = (
	files: ReturnType<typeof at>[],
	value: Parameters<typeof tiers>[0],
) => [...selectGfsKeep(files, tiers(value))].sort();

describe("selectGfsKeep", () => {
	it("keeps the newest backup of each day, not every backup of a day", () => {
		const files = [
			at("2026-12-10T02:00:00Z"),
			at("2026-12-10T14:00:00Z"),
			at("2026-12-09T02:00:00Z"),
			at("2026-12-09T14:00:00Z"),
			at("2026-12-08T14:00:00Z"),
		];
		expect(kept(files, { daily: 2 })).toEqual([
			"2026-12-09T14:00:00Z",
			"2026-12-10T14:00:00Z",
		]);
	});

	it("counts days that have a backup, so a gap does not use up a slot", () => {
		const files = [
			at("2026-12-10T03:00:00Z"),
			at("2026-12-05T03:00:00Z"),
			at("2026-12-01T03:00:00Z"),
		];
		expect(kept(files, { daily: 2 })).toEqual([
			"2026-12-05T03:00:00Z",
			"2026-12-10T03:00:00Z",
		]);
	});

	it("splits weeks on Monday, in UTC", () => {
		// Sunday 2026-12-06 and Monday 2026-12-07 are in different ISO weeks.
		const files = [
			at("2026-12-07T00:30:00Z"),
			at("2026-12-06T23:30:00Z"),
			at("2026-12-01T10:00:00Z"),
		];
		expect(isoWeekKey(new Date("2026-12-06T23:30:00Z"))).toBe("2026-W49");
		expect(isoWeekKey(new Date("2026-12-07T00:30:00Z"))).toBe("2026-W50");
		expect(kept(files, { weekly: 2 })).toEqual([
			"2026-12-06T23:30:00Z",
			"2026-12-07T00:30:00Z",
		]);
	});

	it("puts the first days of January in the previous ISO year's last week", () => {
		expect(isoWeekKey(new Date("2027-01-01T12:00:00Z"))).toBe("2026-W53");
		expect(isoWeekKey(new Date("2027-01-04T12:00:00Z"))).toBe("2027-W01");
	});

	it("keeps the newest backup of each month across a year boundary", () => {
		const files = [
			at("2027-01-15T00:00:00Z"),
			at("2026-12-31T23:59:00Z"),
			at("2026-12-01T00:00:00Z"),
			at("2026-11-30T00:00:00Z"),
			at("2026-10-01T00:00:00Z"),
		];
		expect(kept(files, { monthly: 3 })).toEqual([
			"2026-11-30T00:00:00Z",
			"2026-12-31T23:59:00Z",
			"2027-01-15T00:00:00Z",
		]);
	});

	it("combines tiers: a backup kept by any rule stays, overlaps count once", () => {
		const files = Array.from({ length: 60 }, (_, index) =>
			at(new Date(Date.UTC(2026, 11, 10) - index * 86_400_000).toISOString()),
		);
		const result = selectGfsKeep(
			files,
			tiers({ last: 2, daily: 7, weekly: 4, monthly: 3 }),
		);
		// Daily: Dec 10 back to Dec 4, which covers the 2 latest. Weekly: the
		// weeks of Dec 7 and Nov 30 are covered, adding Nov 29 and Nov 22.
		// Monthly: December is covered, adding Nov 30 and Oct 31.
		const names = [...result].sort();
		expect(names).toContain("2026-12-10T00:00:00.000Z");
		expect(names).toContain("2026-12-04T00:00:00.000Z");
		expect(names).not.toContain("2026-12-03T00:00:00.000Z");
		expect(names).toContain("2026-11-30T00:00:00.000Z");
		expect(names).toContain("2026-10-31T00:00:00.000Z");
		expect(names).toContain("2026-11-22T00:00:00.000Z");
		expect(names).toContain("2026-11-29T00:00:00.000Z");
		expect(result.size).toBe(7 + 2 + 2);
	});

	it("keeps the latest N whatever their dates", () => {
		const files = [
			at("2026-12-10T05:00:00Z"),
			at("2026-12-10T04:00:00Z"),
			at("2026-12-10T03:00:00Z"),
		];
		expect(kept(files, { last: 2 })).toEqual([
			"2026-12-10T04:00:00Z",
			"2026-12-10T05:00:00Z",
		]);
	});

	it("does not depend on the order files are listed in", () => {
		const files = [
			at("2026-12-08T00:00:00Z"),
			at("2026-12-10T00:00:00Z"),
			at("2026-12-09T00:00:00Z"),
		];
		expect(kept(files, { daily: 1 })).toEqual(["2026-12-10T00:00:00Z"]);
	});

	it("keeps everything when no tier is set", () => {
		const files = [at("2026-12-10T00:00:00Z"), at("2026-01-01T00:00:00Z")];
		expect(kept(files, {})).toEqual(files.map((file) => file.name).sort());
	});

	it("returns nothing for an empty destination", () => {
		expect(selectGfsKeep([], tiers({ daily: 7 })).size).toBe(0);
	});
});

describe("parseRcloneTimed", () => {
	it("reads rclone's local time as UTC and keeps names with semicolons", () => {
		expect(
			parseRcloneTimed(
				"2026-12-10 03:00:00;app-2026-12-10.sql.gz\n\n2026-12-09 03:00:00;odd;name.sql.gz\n",
			),
		).toEqual([
			{
				name: "app-2026-12-10.sql.gz",
				time: new Date("2026-12-10T03:00:00Z"),
			},
			{ name: "odd;name.sql.gz", time: new Date("2026-12-09T03:00:00Z") },
		]);
	});
});
