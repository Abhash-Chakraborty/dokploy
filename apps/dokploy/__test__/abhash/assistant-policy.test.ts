import {
	accessDenial,
	actionCapDenial,
	DEFAULT_ASSISTANT_POLICY,
	fallbackMode,
	MAX_ASSISTANT_STEPS,
	messageCapDenial,
	modeDenial,
	normalizeAssistantPolicy,
	startOfUtcDay,
} from "@dokploy/server/services/abhash/agents/assistant";
import {
	MASK,
	redactForAssistant,
	redactText,
	restoreMaskedEnv,
} from "@dokploy/server/services/abhash/agents/redact";
import { describe, expect, it } from "vitest";

const policy = (patch: Record<string, unknown> = {}) =>
	normalizeAssistantPolicy({ ...DEFAULT_ASSISTANT_POLICY, ...patch });

describe("assistant access", () => {
	it("lets everyone in by default", () => {
		expect(
			accessDenial(policy(), { userId: "u", role: "some-custom-role" }),
		).toBeNull();
	});

	it("refuses everyone when the assistant is off", () => {
		expect(
			accessDenial(policy({ enabled: false }), { userId: "u", role: "owner" }),
		).toMatchObject({ code: "FORBIDDEN" });
	});

	it("limits to the listed roles and people", () => {
		const limited = policy({
			everyone: false,
			roles: ["admin"],
			userIds: ["picked"],
		});
		expect(accessDenial(limited, { userId: "u", role: "admin" })).toBeNull();
		expect(
			accessDenial(limited, { userId: "picked", role: "member" }),
		).toBeNull();
		expect(
			accessDenial(limited, { userId: "u", role: "member" })?.message,
		).toMatch(/hasn't given you access/);
	});

	it("refuses a mode the organization turned off", () => {
		const askOnly = policy({ modes: ["ask"] });
		expect(modeDenial(askOnly, "ask")).toBeNull();
		expect(modeDenial(askOnly, "act")?.message).toBe(
			"Act mode isn't allowed in this organization.",
		);
		expect(fallbackMode(policy({ modes: ["propose", "act"] }))).toBe("propose");
	});
});

describe("assistant policy storage", () => {
	it("falls back to defaults for missing or broken fields", () => {
		const stored = normalizeAssistantPolicy({
			modes: ["act", "nonsense", "ask"] as never,
			maxSteps: 999,
			caps: { messages: -3, actions: 10 } as never,
		});
		expect(stored.modes).toEqual(["ask", "act"]);
		expect(stored.maxSteps).toBe(MAX_ASSISTANT_STEPS);
		expect(stored.caps).toEqual({
			messages: null,
			actions: 10,
			tokens: DEFAULT_ASSISTANT_POLICY.caps.tokens,
		});
		expect(normalizeAssistantPolicy(null)).toEqual(DEFAULT_ASSISTANT_POLICY);
	});
});

describe("assistant caps", () => {
	const caps = { messages: 2, actions: 1, tokens: 1000 };

	it("allows use under every cap", () => {
		expect(
			messageCapDenial(caps, { messages: 1, actions: 0, tokens: 999 }),
		).toBeNull();
		expect(actionCapDenial(caps, 0)).toBeNull();
	});

	it("says clearly which cap was reached", () => {
		expect(
			messageCapDenial(caps, { messages: 2, actions: 0, tokens: 0 }),
		).toEqual({
			code: "TOO_MANY_REQUESTS",
			message:
				"Daily cap reached: you've used all 2 assistant messages for today. It resets at midnight UTC.",
		});
		expect(
			messageCapDenial(caps, { messages: 0, actions: 0, tokens: 1000 })
				?.message,
		).toMatch(/1,000 assistant tokens/);
		expect(actionCapDenial(caps, 1)?.message).toMatch(/assistant actions/);
	});

	it("treats a null cap as no cap", () => {
		const none = { messages: null, actions: null, tokens: null };
		expect(
			messageCapDenial(none, { messages: 1e6, actions: 1e6, tokens: 1e9 }),
		).toBeNull();
		expect(actionCapDenial(none, 1e6)).toBeNull();
	});

	it("counts from midnight UTC", () => {
		expect(startOfUtcDay(new Date("2026-12-11T23:59:00Z")).toISOString()).toBe(
			"2026-12-11T00:00:00.000Z",
		);
	});
});

describe("assistant masking", () => {
	const shapes: [string, string][] = [
		["GitHub token", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
		[
			"GitHub fine-grained token",
			"github_pat_11ABCDEFG0123456789_abcdefghijkl",
		],
		["GitLab token", "glpat-abcdefghijklmnopqrst"],
		["Slack token", "xoxb-123456789012-abcdefghij"],
		["AWS key id", "AKIAIOSFODNN7EXAMPLE"],
		["API key", "sk-ant-api03-abcdefghijklmnopqrstuvwxyz"],
		["Stripe key", "sk_live_abcdefghijklmnop"],
		["Google key", "AIzaSyA1234567890abcdefghijklmnopqrstuv"],
		["Dokploy key", "dkp_agent_abcdefghijklmnopqrstuv"],
		["JWT", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijk"],
	];

	for (const [label, secret] of shapes) {
		it(`masks a ${label} in text`, () => {
			const out = redactText(`step 3: using ${secret} now`);
			expect(out).not.toContain(secret);
			expect(out).toContain("step 3: using");
		});
	}

	it("masks passwords in URLs, headers and assignments", () => {
		const out = redactText(
			[
				"redis://default:p4ss@cache:6379",
				"Authorization: Bearer abcdefghijklmnop",
				'POSTGRES_PASSWORD=hunter2 "apiKey": "k-123" db_secret: xyz',
			].join("\n"),
		);
		expect(out).not.toMatch(/p4ss|abcdefghijklmnop|hunter2|k-123|xyz/);
		expect(out).toContain("redis://default:");
		expect(out).toContain("POSTGRES_PASSWORD=");
	});

	it("masks private keys, even cut off", () => {
		const key =
			"-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----";
		expect(redactText(`key:\n${key}\ndone`)).toBe(
			`key:\n[private key ${MASK}]\ndone`,
		);
		expect(redactText("-----BEGIN OPENSSH PRIVATE KEY-----\nb3Blbn")).toBe(
			`[private key ${MASK}]`,
		);
	});

	it("keeps vault references and ordinary text", () => {
		const text = "API_KEY=${{secret.API_KEY}}\nPORT=3000\nDeployed web in 4s";
		expect(redactText(text)).toBe(text);
	});

	it("masks credential fields by name, keeping ids", () => {
		const out = redactForAssistant({
			name: "s3",
			secretAccessKey: "abc",
			githubWebhookSecret: "def",
			dbPassword: "ghi",
			sshKeyId: "key-1",
			tokenId: "t-1",
			env: "A=1",
			nested: [{ authToken: "jkl", host: "x" }],
		});
		expect(out).toEqual({
			name: "s3",
			secretAccessKey: MASK,
			githubWebhookSecret: MASK,
			dbPassword: MASK,
			sshKeyId: "key-1",
			tokenId: "t-1",
			env: `A=${MASK}`,
			nested: [{ authToken: MASK, host: "x" }],
		});
	});

	it("keeps stored values for lines the model only saw masked", () => {
		expect(restoreMaskedEnv(`A=${MASK}\nB=new\nC=3`, "A=secret\nB=old")).toBe(
			"A=secret\nB=new\nC=3",
		);
		expect(() => restoreMaskedEnv(`Z=${MASK}`, "A=1")).toThrow(/Z/);
	});
});
