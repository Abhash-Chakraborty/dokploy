import { describe, expect, it } from "vitest";
import {
	inboxText,
	shortAge,
} from "../../src/components/abhash/notifications/inbox-text";

describe("inboxText", () => {
	it("leaves out facts the title already says", () => {
		expect(
			inboxText({
				title: "CI failed: acme/shop · test",
				facts: [
					{ name: "Repository", value: "acme/shop" },
					{ name: "Workflow", value: "Checks" },
					{ name: "Job", value: "test" },
				],
			}),
		).toEqual({
			kind: "CI failed",
			subject: "acme/shop · test",
			details: "Workflow: Checks",
		});
	});

	it("keeps a title without a kind whole", () => {
		const text = inboxText({ title: "Disk almost full", facts: [] });
		expect(text).toEqual({
			kind: null,
			subject: "Disk almost full",
			details: "",
		});
	});
});

describe("shortAge", () => {
	const now = Date.UTC(2026, 11, 22, 12);
	it.each([
		[20_000, "now"],
		[5 * 60_000, "5m"],
		[3 * 3_600_000, "3h"],
		[50 * 3_600_000, "2d"],
		[-60_000, "now"],
	])("%i ms ago reads %s", (ago, text) => {
		expect(shortAge(new Date(now - ago), now)).toBe(text);
	});
});
