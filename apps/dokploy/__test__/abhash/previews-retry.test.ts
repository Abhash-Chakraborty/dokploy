import { describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/db", () => ({ db: {} }));

const { notReadyReason, RETRY_DELAYS_MS } = await import(
	"@dokploy/server/services/abhash/previews/service"
);

describe("notReadyReason", () => {
	it("treats a page that answered normally as ready", () => {
		expect(notReadyReason({ status: 200, title: "Dashboard" })).toBeNull();
		expect(notReadyReason({ status: 401, title: "Sign in" })).toBeNull();
	});

	it("waits while the app is not up yet", () => {
		expect(notReadyReason({ unreachable: true })).toMatch(/did not answer/);
		expect(notReadyReason({ status: 502 })).toMatch(/502/);
		expect(notReadyReason({ status: 503, title: "x" })).toMatch(/503/);
		expect(notReadyReason({ status: 404 })).toMatch(/404/);
		expect(notReadyReason({ blank: true, status: 200 })).toMatch(/blank/);
	});

	it("spots proxy error pages served with 200", () => {
		expect(
			notReadyReason({ status: 200, title: "404 page not found" }),
		).toMatch(/proxy/);
		expect(notReadyReason({ status: 200, title: "Service Not Found" })).toMatch(
			/proxy/,
		);
		expect(notReadyReason({ status: 200, title: "Bad Gateway" })).toMatch(
			/proxy/,
		);
	});

	it("retries for a few minutes in total", () => {
		const total = RETRY_DELAYS_MS.reduce((a: number, b: number) => a + b, 0);
		expect(total).toBeGreaterThanOrEqual(3 * 60_000);
		expect(total).toBeLessThanOrEqual(5 * 60_000);
	});
});
