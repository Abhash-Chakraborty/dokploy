import {
	adminRole,
	memberRole,
	ownerRole,
} from "@dokploy/server/lib/access-control";
import {
	deployerRole,
	developerRole,
	scopeAdminRole,
	viewerRole,
} from "@dokploy/server/services/abhash/rbac/roles";
import {
	hasMaskedFields,
	keepMaskedFields,
	MASKED_ENV_VALUE,
	maskEnvInRows,
	maskEnvValues,
	mergeMaskedEnv,
} from "@dokploy/server/services/abhash/secrets/env-mask";
import {
	effectiveSecretRight,
	projectMayResolve,
	type SecretAccessor,
} from "@dokploy/server/services/abhash/vault/access";
import { describe, expect, it } from "vitest";

const M = MASKED_ENV_VALUE;

describe("masking variable values", () => {
	it("keeps names, comments and references", () => {
		const text = [
			"# database",
			"DATABASE_URL=postgres://u:p@db/app",
			"SHARED=${{project.API_URL}}",
			"",
			"export TOKEN=abc",
		].join("\n");
		expect(maskEnvValues(text)).toBe(
			[
				"# database",
				`DATABASE_URL=${M}`,
				"SHARED=${{project.API_URL}}",
				"",
				`export TOKEN=${M}`,
			].join("\n"),
		);
	});

	it("masks a multi-line quoted value as one entry", () => {
		const text = 'KEY="-----BEGIN KEY-----\nabc=\n-----END KEY-----"\nNEXT=1';
		expect(maskEnvValues(text)).toBe(`KEY=${M}\nNEXT=${M}`);
	});

	it("masks only rows of services, projects and environments", () => {
		const data = {
			applicationId: "a1",
			env: "A=1",
			buildArgs: "B=2",
			environment: {
				environmentId: "e1",
				env: "C=3",
				project: { projectId: "p1", env: "D=4" },
			},
			traefik: { env: "KEEP=1" },
		};
		const out = maskEnvInRows(data);
		expect(out.env).toBe(`A=${M}`);
		expect(out.buildArgs).toBe(`B=${M}`);
		expect(out.environment.env).toBe(`C=${M}`);
		expect(out.environment.project.env).toBe(`D=${M}`);
		expect(out.traefik.env).toBe("KEEP=1");
	});

	it("walks arrays from list endpoints", () => {
		const out = maskEnvInRows([{ composeId: "c", env: "X=1" }]);
		expect(out[0]?.env).toBe(`X=${M}`);
	});
});

describe("merge on write", () => {
	const stored = 'A=1\nB="multi\nline"\nC=3';

	it("keeps the stored value for masked lines", () => {
		expect(mergeMaskedEnv(`A=${M}\nB=${M}\nC=changed\nD=new`, stored)).toBe(
			'A=1\nB="multi\nline"\nC=changed\nD=new',
		);
	});

	it("drops a removed variable and keeps order of the new text", () => {
		expect(mergeMaskedEnv(`C=${M}\nA=${M}`, stored)).toBe("C=3\nA=1");
	});

	it("rejects a masked line with nothing stored", () => {
		expect(() => mergeMaskedEnv(`NEW=${M}`, stored)).toThrow(/NEW/);
	});

	it("leaves text without masks untouched", () => {
		expect(mergeMaskedEnv("A=2", stored)).toBe("A=2");
	});

	it("restores every env-like field of an update", () => {
		const input = { env: `A=${M}`, buildSecrets: `S=${M}`, name: "x" };
		expect(hasMaskedFields(input)).toBe(true);
		expect(
			keepMaskedFields(input, { env: "A=1", buildSecrets: "S=secret" }),
		).toEqual({ env: "A=1", buildSecrets: "S=secret", name: "x" });
	});
});

describe("reveal right defaults", () => {
	const can = (
		role: { authorize: (p: Record<string, string[]>) => { success: boolean } },
		resource: string,
	) => role.authorize({ [resource]: ["reveal"] }).success;

	it("owners, admins and members keep seeing values", () => {
		for (const role of [ownerRole, adminRole, memberRole]) {
			for (const resource of [
				"envVars",
				"projectEnvVars",
				"environmentEnvVars",
			]) {
				expect(can(role, resource)).toBe(true);
			}
		}
	});

	it("developer and project admin bindings reveal; viewer and deployer don't", () => {
		expect(can(developerRole, "envVars")).toBe(true);
		expect(can(scopeAdminRole, "projectEnvVars")).toBe(true);
		expect(can(viewerRole, "envVars")).toBe(false);
		expect(can(deployerRole, "envVars")).toBe(false);
	});
});

describe("vault access lists", () => {
	const who = (over: Partial<SecretAccessor> = {}): SecretAccessor => ({
		userId: "u1",
		role: "member",
		admin: false,
		inScope: true,
		projectIds: ["p1"],
		...over,
	});

	it("falls back to scope rules with no list", () => {
		expect(effectiveSecretRight({}, who())).toBe("manage");
		expect(effectiveSecretRight({}, who({ inScope: false }))).toBeNull();
	});

	it("grants a listed person outside the scope", () => {
		const access = { use: [{ type: "user" as const, id: "u9" }] };
		expect(
			effectiveSecretRight(access, who({ userId: "u9", inScope: false })),
		).toBe("use");
	});

	it("shuts out people in scope but not listed", () => {
		const access = { read: [{ type: "role" as const, id: "contractor" }] };
		expect(effectiveSecretRight(access, who())).toBeNull();
		expect(effectiveSecretRight(access, who({ role: "contractor" }))).toBe(
			"read",
		);
	});

	it("takes the highest matching right", () => {
		const access = {
			use: [{ type: "project" as const, id: "p1" }],
			manage: [{ type: "user" as const, id: "u1" }],
		};
		expect(effectiveSecretRight(access, who())).toBe("manage");
	});

	it("admins always manage", () => {
		const access = { use: [{ type: "user" as const, id: "other" }] };
		expect(effectiveSecretRight(access, who({ admin: true }))).toBe("manage");
	});

	it("limits deploys to listed projects", () => {
		expect(projectMayResolve({}, "p1")).toBe(true);
		expect(projectMayResolve({ use: [{ type: "user", id: "u" }] }, "p1")).toBe(
			true,
		);
		expect(
			projectMayResolve({ use: [{ type: "project", id: "p2" }] }, "p1"),
		).toBe(false);
		expect(
			projectMayResolve({ read: [{ type: "project", id: "p1" }] }, "p1"),
		).toBe(true);
	});
});
