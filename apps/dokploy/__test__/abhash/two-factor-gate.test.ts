import {
	isAgentEmail,
	TWO_FACTOR_SETUP_MESSAGE,
	twoFactorGateAllows,
} from "@dokploy/server/services/abhash/two-factor-gate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TWO_FACTOR_SETUP_MESSAGE as CLIENT_MESSAGE } from "~/lib/two-factor";

const state = vi.hoisted(() => ({
	settings: new Map<string, unknown>(),
	totp: new Map<string, boolean>(),
	passkeys: new Set<string>(),
}));

vi.mock("@dokploy/server", () => {
	const fns = new Map<string, unknown>();
	return new Proxy(
		{},
		{
			has: (_, key) => typeof key === "string" && key !== "then",
			get: (_, key) => {
				if (typeof key !== "string" || key === "then") return undefined;
				if (key === "IS_CLOUD") return false;
				if (!fns.has(key))
					fns.set(
						key,
						vi.fn(async () => undefined),
					);
				return fns.get(key);
			},
		},
	);
});

// Lookups are keyed by the user id in the query's parameters.
vi.mock("@dokploy/server/db", async () => {
	const { PgDialect } = await import("drizzle-orm/pg-core");
	const idOf = (where: unknown) =>
		new PgDialect().sqlToQuery(where as never).params[0] as string;
	return {
		db: {
			query: {
				user: {
					findFirst: vi.fn(async ({ where }: { where: unknown }) => ({
						twoFactorEnabled: state.totp.get(idOf(where)) ?? false,
					})),
				},
				passkey: {
					findFirst: vi.fn(async ({ where }: { where: unknown }) =>
						state.passkeys.has(idOf(where)) ? { id: "pk" } : undefined,
					),
				},
			},
		},
	};
});

vi.mock("@dokploy/server/services/abhash/flags", () => ({
	isFlagEnabled: async () => false,
	getSetting: async (key: string, fallback: unknown) =>
		state.settings.has(key) ? state.settings.get(key) : fallback,
	setSetting: async (key: string, value: unknown) => {
		state.settings.set(key, value);
	},
}));
vi.mock("@dokploy/server/services/sensitive-action", () => ({
	isSensitiveActionAllowed: async () => true,
	SENSITIVE_VERIFICATION_REQUIRED: "SENSITIVE_VERIFICATION_REQUIRED",
}));
vi.mock(
	"@dokploy/server/services/abhash/notifications/security-events",
	() => ({ notifyRoleChanged: async () => undefined }),
);
vi.mock("@dokploy/server/lib/auth", () => ({ validateRequest: vi.fn() }));
// The DevOps gate has its own tests; here only the owner-only rule matters.
vi.mock("@dokploy/server/services/abhash/devops", () => ({
	assertDevops: async () => undefined,
	devopsAreaOf: () => null,
	devopsAreaOfError: () => null,
}));
const audit = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/server/api/utils/audit", () => ({ audit }));

const { abhashAccessRouter } = await import(
	"@/server/api/routers/abhash/access"
);
const { createTRPCRouter } = await import("@/server/api/trpc");
const { needsTwoFactorOverWss } = await import("@/server/wss/plan");

// Mounted under its real name, since the gate matches full procedure paths.
const router = createTRPCRouter({ access: abhashAccessRouter });

const REQUIRED = "auth.require2fa:org-1";

const caller = (
	user: { id: string; email: string; role?: string },
	options: { apiKey?: boolean } = {},
) =>
	router.createCaller({
		session: { activeOrganizationId: "org-1", id: `s-${Math.random()}` },
		user: { role: "member", ...user },
		req: {
			headers: options.apiKey ? { "x-api-key": "key" } : {},
			socket: {},
		},
	} as never);

const dev = { id: "dev-1", email: "dev@example.test" };
const owner = { id: "owner-1", email: "owner@example.test", role: "owner" };

beforeEach(() => {
	state.settings.clear();
	state.totp.clear();
	state.passkeys.clear();
	audit.mockClear();
});

describe("two-factor gate", () => {
	it("lets everything through while the setting is off", async () => {
		await expect(caller(dev).access.status()).resolves.toBeDefined();
	});

	it("blocks other procedures for a member without TOTP or a passkey", async () => {
		state.settings.set(REQUIRED, true);
		await expect(caller(dev).access.status()).rejects.toMatchObject({
			code: "FORBIDDEN",
			message: TWO_FACTOR_SETUP_MESSAGE,
		});
		await expect(caller(dev).access.members.list()).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
	});

	it("keeps the setup page's own status call open", async () => {
		state.settings.set(REQUIRED, true);
		await expect(caller(dev).access.twoFactor.status()).resolves.toEqual({
			required: true,
			totp: false,
			passkey: false,
			mustSetUp: true,
		});
	});

	it("allows members with TOTP or with a passkey", async () => {
		state.settings.set(REQUIRED, true);
		state.totp.set("dev-1", true);
		await expect(caller(dev).access.status()).resolves.toBeDefined();
		state.totp.clear();
		state.passkeys.add("dev-1");
		await expect(caller(dev).access.status()).resolves.toBeDefined();
	});

	it("does not apply to API keys, which is how agents act", async () => {
		state.settings.set(REQUIRED, true);
		const agent = { id: "agent-1", email: "deploy-bot@agents.invalid" };
		await expect(
			caller(agent, { apiKey: true }).access.status(),
		).resolves.toBeDefined();
		await expect(
			caller(dev, { apiKey: true }).access.status(),
		).resolves.toBeDefined();
	});

	it("does not trust an agent-looking email on a browser session", async () => {
		state.settings.set(REQUIRED, true);
		const lookalike = { id: "dev-2", email: "me@agents.invalid" };
		await expect(caller(lookalike).access.status()).rejects.toMatchObject({
			code: "FORBIDDEN",
		});
	});

	it("only opens the setup paths", () => {
		for (const path of [
			"user.get",
			"user.listPasskeys",
			"access.twoFactor.status",
			"sensitiveAction.verifyPassword",
		]) {
			expect(twoFactorGateAllows(path, true)).toBe(true);
		}
		for (const path of [
			"project.all",
			"access.twoFactor.setRequired",
			"user.update",
			"settings.reloadServer",
		]) {
			expect(twoFactorGateAllows(path, true)).toBe(false);
			expect(twoFactorGateAllows(path, false)).toBe(true);
		}
	});

	it("closes terminals and log streams the same way", async () => {
		state.settings.set(REQUIRED, true);
		const session = { activeOrganizationId: "org-1" };
		await expect(needsTwoFactorOverWss(dev, session)).resolves.toBe(true);
		await expect(
			needsTwoFactorOverWss({ id: "a", email: "x@agents.invalid" }, session),
		).resolves.toBe(true);
		await expect(
			needsTwoFactorOverWss(dev, { ...session, apiKeyId: "k" }),
		).resolves.toBe(false);
		await expect(needsTwoFactorOverWss(null, session)).resolves.toBe(false);
	});

	it("recognises agent addresses", () => {
		expect(isAgentEmail("Bot@Agents.Invalid")).toBe(true);
		expect(isAgentEmail("someone@agents.invalid.example")).toBe(false);
		expect(isAgentEmail(undefined)).toBe(false);
	});

	it("sends the message the dashboard redirects on", () => {
		expect(CLIENT_MESSAGE).toBe(TWO_FACTOR_SETUP_MESSAGE);
	});
});

describe("require two-factor switch", () => {
	it("refuses to turn on until the owner has a second factor", async () => {
		await expect(
			caller(owner).access.twoFactor.setRequired({ enabled: true }),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: "Set up two-factor for your own account first",
		});
		expect(state.settings.get(REQUIRED)).toBeUndefined();
	});

	it("turns on with a passkey and writes the audit log both ways", async () => {
		state.passkeys.add("owner-1");
		await caller(owner).access.twoFactor.setRequired({ enabled: true });
		expect(state.settings.get(REQUIRED)).toBe(true);
		await caller(owner).access.twoFactor.setRequired({ enabled: false });
		expect(state.settings.get(REQUIRED)).toBe(false);
		expect(audit).toHaveBeenCalledTimes(2);
		expect(audit.mock.calls.map((c) => (c as unknown[])[1])).toEqual([
			expect.objectContaining({
				resourceName: "require-two-factor",
				metadata: { enabled: true },
			}),
			expect.objectContaining({
				resourceName: "require-two-factor",
				metadata: { enabled: false },
			}),
		]);
	});

	it("is owner only", async () => {
		state.totp.set("admin-1", true);
		await expect(
			caller({
				id: "admin-1",
				email: "admin@example.test",
				role: "admin",
			}).access.twoFactor.setRequired({ enabled: true }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
	});
});
