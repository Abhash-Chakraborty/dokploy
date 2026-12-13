import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	settings: new Map<string, unknown>(),
	invitation: null as null | {
		id: string;
		organizationId: string;
		role: string;
		inviterId: string;
	},
	provider: { jitEnabled: true, enabled: true },
	existingMember: null as unknown,
	inserted: [] as unknown[],
}));

vi.mock("@dokploy/server/db", () => {
	const chain = () => {
		const self = {
			values: (v: unknown) => {
				state.inserted.push(v);
				return self;
			},
			set: () => self,
			where: async () => undefined,
			onConflictDoNothing: () => self,
			onConflictDoUpdate: () => self,
			returning: async () => [{ id: "member-new", role: "member" }],
		};
		return self;
	};
	return {
		db: {
			insert: chain,
			update: chain,
			delete: chain,
			query: {
				abhashSettings: {
					findMany: vi.fn(async () =>
						[...state.settings].map(([key, value]) => ({ key, value })),
					),
				},
				invitation: { findFirst: vi.fn(async () => state.invitation) },
				ssoProvider: {
					findFirst: vi.fn(async () => ({
						providerId: "authentik",
						organizationId: "org-1",
					})),
				},
				abhashSsoProvider: {
					findFirst: vi.fn(async () => ({
						providerId: "authentik",
						defaultRole: "member",
						...state.provider,
					})),
				},
				member: { findFirst: vi.fn(async () => state.existingMember) },
				organizationRole: { findFirst: vi.fn(async () => undefined) },
			},
		},
	};
});

vi.mock("@dokploy/server/services/abhash/flags", () => ({
	isFlagEnabled: async () => true,
	getSetting: async (key: string, fallback: unknown) =>
		state.settings.get(key) ?? fallback,
	setSetting: async (key: string, value: unknown) => {
		state.settings.set(key, value);
	},
}));

vi.mock("@dokploy/server/services/abhash/invite-grants", () => ({
	applyInviteGrants: vi.fn(async () => 0),
}));

const policyModule = await import(
	"@dokploy/server/services/abhash/access-rules/email-policy"
);
const { checkEmailAllowed, normalizePolicy, DEFAULT_EMAIL_POLICY } =
	policyModule;
const sso = await import("@dokploy/server/services/abhash/sso/provisioning");

const policy = (patch: Partial<typeof DEFAULT_EMAIL_POLICY>) => ({
	...DEFAULT_EMAIL_POLICY,
	...patch,
});

const setPolicy = (patch: Partial<typeof DEFAULT_EMAIL_POLICY>) =>
	state.settings.set("access.emailPolicy:org-1", policy(patch));

beforeEach(() => {
	state.settings.clear();
	state.invitation = null;
	state.provider = { jitEnabled: true, enabled: true };
	state.existingMember = null;
	state.inserted = [];
});

describe("email domain matching", () => {
	it("lets anyone in when there are no rules", () => {
		expect(checkEmailAllowed(policy({}), "a@anything.io")).toEqual({
			ok: true,
		});
	});

	it("allows listed domains and names the domain when it refuses", () => {
		const rules = policy({ allowed: ["example.com"] });
		expect(checkEmailAllowed(rules, "Ada@Example.com").ok).toBe(true);
		expect(checkEmailAllowed(rules, "ada@example.org")).toEqual({
			ok: false,
			reason: "example.org isn't an allowed email domain for this organization",
		});
	});

	it("matches subdomains only through a *. entry", () => {
		expect(
			checkEmailAllowed(
				policy({ allowed: ["example.com"] }),
				"a@eu.example.com",
			).ok,
		).toBe(false);
		const wildcard = policy({ allowed: ["*.example.com"] });
		expect(checkEmailAllowed(wildcard, "a@eu.example.com").ok).toBe(true);
		expect(checkEmailAllowed(wildcard, "a@a.b.example.com").ok).toBe(true);
		expect(checkEmailAllowed(wildcard, "a@example.com").ok).toBe(false);
		expect(checkEmailAllowed(wildcard, "a@badexample.com").ok).toBe(false);
	});

	it("lets blocked win over allowed, and exceptions win over both", () => {
		const rules = policy({
			allowed: ["*.github.com", "github.com"],
			blocked: ["users.noreply.github.com"],
			exceptions: ["bot@users.noreply.github.com"],
		});
		expect(checkEmailAllowed(rules, "x@users.noreply.github.com")).toEqual({
			ok: false,
			reason: "users.noreply.github.com addresses can't join this organization",
		});
		expect(checkEmailAllowed(rules, "bot@users.noreply.github.com").ok).toBe(
			true,
		);
		expect(checkEmailAllowed(rules, "x@github.com").ok).toBe(true);
	});

	it("lets externals in from any domain that is not blocked, when switched on", () => {
		const rules = policy({ allowed: ["example.com"], blocked: ["spam.io"] });
		expect(
			checkEmailAllowed(rules, "c@contractor.dev", { external: true }).ok,
		).toBe(true);
		expect(checkEmailAllowed(rules, "c@spam.io", { external: true }).ok).toBe(
			false,
		);
		expect(
			checkEmailAllowed(
				{ ...rules, externalsAnyDomain: false },
				"c@contractor.dev",
				{ external: true },
			).ok,
		).toBe(false);
	});
});

describe("saving a policy", () => {
	it("lowercases, strips a leading @ and drops duplicates", () => {
		expect(
			normalizePolicy({
				allowed: [" Example.com", "@example.com", "*.Corp.example"],
				exceptions: ["Ada@Partner.dev"],
			}),
		).toEqual({
			allowed: ["example.com", "*.corp.example"],
			blocked: [],
			exceptions: ["ada@partner.dev"],
			externalsAnyDomain: true,
		});
	});

	it("refuses entries that are not domains or addresses", () => {
		expect(() => normalizePolicy({ blocked: ["not a domain"] })).toThrow(
			"not a domain isn't a domain",
		);
		expect(() => normalizePolicy({ allowed: ["example"] })).toThrow();
		expect(() => normalizePolicy({ exceptions: ["nobody"] })).toThrow(
			"nobody isn't an email address",
		);
	});
});

describe("join checks", () => {
	it("reads the organization's saved policy", async () => {
		setPolicy({ allowed: ["example.com"] });
		expect(await policyModule.joinError("org-1", "a@example.com")).toBeNull();
		expect(await policyModule.joinError("org-1", "a@other.dev")).toMatch(
			"other.dev isn't an allowed",
		);
		expect(await policyModule.joinError("org-2", "a@other.dev")).toBeNull();
	});

	it("treats an invitation marked external as external", async () => {
		setPolicy({ allowed: ["example.com"] });
		state.invitation = {
			id: "inv-1",
			organizationId: "org-1",
			role: "member",
			inviterId: "u-admin",
		};
		expect(
			await policyModule.invitationJoinError("inv-1", "c@contractor.dev"),
		).toMatch("contractor.dev");
		state.settings.set("invite.external:inv-1", {
			expiresAt: null,
			sponsorUserId: null,
			note: null,
		});
		expect(
			await policyModule.invitationJoinError("inv-1", "c@contractor.dev"),
		).toBeNull();
	});
});

describe("SSO joins", () => {
	it("refuses a just-in-time sign-up from a domain that isn't allowed", async () => {
		setPolicy({ allowed: ["example.com"] });
		await expect(
			sso.assertSsoSignUpAllowed("authentik", "a@other.dev"),
		).rejects.toThrow("other.dev isn't an allowed email domain");
		await expect(
			sso.assertSsoSignUpAllowed("authentik", "a@example.com"),
		).resolves.toBeUndefined();
	});

	it("refuses to add an existing account to the organization from a blocked domain", async () => {
		setPolicy({ blocked: ["other.dev"] });
		await expect(
			sso.ensureSsoMembership({ id: "u1", email: "a@other.dev" }, "authentik"),
		).rejects.toThrow("other.dev addresses can't join");
		expect(state.inserted).toEqual([]);
	});

	it("marks an SSO member external when their invitation says so", async () => {
		setPolicy({ allowed: ["example.com"] });
		state.provider = { jitEnabled: false, enabled: true };
		state.invitation = {
			id: "inv-2",
			organizationId: "org-1",
			role: "member",
			inviterId: "u-admin",
		};
		state.settings.set("invite.external:inv-2", {
			expiresAt: "2027-01-31T23:59:59.000Z",
			sponsorUserId: "u-admin",
			note: "Audit",
		});
		await sso.ensureSsoMembership(
			{ id: "u2", email: "c@contractor.dev" },
			"authentik",
		);
		expect(state.inserted).toContainEqual(
			expect.objectContaining({
				memberId: "member-new",
				userId: "u2",
				organizationId: "org-1",
				sponsorUserId: "u-admin",
				note: "Audit",
				expiresAt: new Date("2027-01-31T23:59:59.000Z"),
			}),
		);
	});
});
