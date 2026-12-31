import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	values: vi.fn((_row: Record<string, unknown>) => ({
		returning: async () => [],
	})),
}));

vi.mock("@dokploy/server/db", () => ({
	db: { insert: () => ({ values: mocks.values }) },
}));

import { createAuditLog } from "@dokploy/server/services/abhash/audit-log";

const event = {
	organizationId: "org-1",
	userId: "user-1",
	userEmail: "a@example.com",
	userRole: "member",
	action: "update",
	resourceType: "user",
} as const;

describe("createAuditLog", () => {
	beforeEach(() => vi.clearAllMocks());

	it("records a success unless told otherwise", async () => {
		await createAuditLog(event);
		expect(mocks.values.mock.calls[0]?.[0]).toMatchObject({
			status: "success",
		});
	});

	it("keeps who refused what, and where the request came from", async () => {
		await createAuditLog({
			...event,
			status: "denied",
			operation: "user.update",
			request: { ip: "203.0.113.9", userAgent: "curl/8" },
		});
		expect(mocks.values.mock.calls[0]?.[0]).toMatchObject({
			status: "denied",
			operation: "user.update",
			ip: "203.0.113.9",
			userAgent: "curl/8",
		});
	});
});
