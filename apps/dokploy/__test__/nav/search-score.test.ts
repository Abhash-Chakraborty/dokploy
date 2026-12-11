import { describe, expect, it } from "vitest";
import { searchScore } from "~/components/dashboard/search-command-dialog";

describe("searchScore", () => {
	it("matches word prefixes", () => {
		expect(
			searchScore("service Storefront storefront-abc Shop production", "stor"),
		).toBe(1);
	});

	it("rejects scattered letters", () => {
		expect(searchScore("Requests traefik access log Pages", "stor")).toBe(0);
	});

	it("needs every word", () => {
		expect(searchScore("Logs of Cache", "logs cache")).toBe(1);
		expect(searchScore("Logs of Cache", "logs redis")).toBe(0);
	});

	it("ranks substrings below prefixes", () => {
		expect(searchScore("restore drill", "stor")).toBeLessThan(1);
		expect(searchScore("restore drill", "stor")).toBeGreaterThan(0);
	});
});
