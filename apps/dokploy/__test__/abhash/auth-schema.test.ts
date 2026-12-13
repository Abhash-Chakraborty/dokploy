import { describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/db", () => ({ db: {} }));

describe("Better Auth schema check", () => {
	// Better Auth rejects every auth request when the Drizzle schema cannot
	// hold what its plugins write, so a mismatch here means nobody can sign in.
	it("accepts the Drizzle schema for the configured plugins", async () => {
		const { auth } = await import("@dokploy/server/lib/auth-cli");
		const context = await auth.$context;
		await expect(context.checkSchema?.() ?? Promise.resolve()).resolves.toBe(
			undefined,
		);
	});
});
