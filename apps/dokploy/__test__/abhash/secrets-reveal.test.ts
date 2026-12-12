import { beforeEach, describe, expect, it, vi } from "vitest";

const audit = vi.fn();
const checkService = vi.fn();
const checkPermission = vi.fn();
const v2 = vi.fn();
const hidden = vi.fn();
const appRow = vi.fn();

vi.mock("@dokploy/server/db", () => ({
	db: {
		query: {
			applications: { findFirst: () => appRow() },
			projects: {
				findFirst: () => ({ projectId: "p1", name: "shop", env: "P=1" }),
			},
		},
	},
}));
vi.mock("@dokploy/server/services/permission", () => ({
	checkServicePermissionAndAccess: (...a: unknown[]) => checkService(...a),
	checkPermission: (...a: unknown[]) => checkPermission(...a),
	checkEnvironmentAccess: vi.fn(),
	findMemberByUserId: vi.fn(async () => ({ accessedProjects: ["p1"] })),
}));
vi.mock("@dokploy/server/services/abhash/rbac", () => ({
	rbacV2Enabled: () => v2(),
}));
vi.mock("@dokploy/server/services/abhash/rbac/resolver", () => ({
	secretsHiddenAt: (...a: unknown[]) => hidden(...a),
}));
vi.mock("@/server/api/utils/audit", () => ({
	audit: (...a: unknown[]) => audit(...a),
}));

import { revealVariables } from "@/server/api/utils/reveal-env";

const ctx = () => ({
	user: { id: "u1", role: "member", email: "a@example.com" },
	session: { activeOrganizationId: "o1" },
	abhashRedact: { secrets: false, revealed: false },
});

describe("revealing variable values", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		v2.mockResolvedValue(false);
		appRow.mockResolvedValue({
			appName: "web",
			env: "A=1",
			buildArgs: "B=2",
			buildSecrets: null,
			previewEnv: null,
			previewBuildArgs: null,
			previewBuildSecrets: null,
		});
	});

	it("returns values, logs the reveal and lets them through unmasked", async () => {
		const c = ctx();
		const out = await revealVariables(c as never, {
			target: "application",
			id: "app1",
		});
		expect(out.env).toBe("A=1");
		expect(out.buildArgs).toBe("B=2");
		expect(checkService).toHaveBeenCalledWith(c, "app1", {
			envVars: ["reveal"],
		});
		expect(audit).toHaveBeenCalledWith(
			c,
			expect.objectContaining({ action: "reveal", resourceId: "app1" }),
		);
		expect(c.abhashRedact.revealed).toBe(true);
	});

	it("refuses without the reveal right and logs nothing", async () => {
		checkService.mockRejectedValue(new Error("Permission denied"));
		await expect(
			revealVariables(ctx() as never, { target: "application", id: "app1" }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(audit).not.toHaveBeenCalled();
	});

	it("uses the scoped engine for project variables", async () => {
		v2.mockResolvedValue(true);
		hidden.mockResolvedValue(true);
		await expect(
			revealVariables(ctx() as never, { target: "project", id: "p1" }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		hidden.mockResolvedValue(false);
		const out = await revealVariables(ctx() as never, {
			target: "project",
			id: "p1",
		});
		expect(out.env).toBe("P=1");
	});
});
