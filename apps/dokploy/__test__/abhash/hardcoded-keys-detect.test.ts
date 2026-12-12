import {
	assignedName,
	findHardcodedSecrets,
	isPlaceholder,
	rotationUrl,
	suggestVariableName,
} from "@dokploy/server/services/abhash/secrets/detect";
import { describe, expect, it } from "vitest";

// Built at runtime so the test file itself never holds a key-shaped literal.
const k = (...parts: string[]) => parts.join("");
const body = "A1b2C3d4E5f6G7h8".repeat(3);

const rulesIn = (text: string, file = "config.yml") =>
	findHardcodedSecrets(text, file).map((h) => h.rule);

describe("findHardcodedSecrets", () => {
	it.each([
		["aws-access-key-id", `key: ${k("AKIA", "Q3EGRZ7TUVWXY2HM")}`],
		[
			"aws-secret-access-key",
			`aws_secret_access_key = ${k("wJalrXUtnFEMI/K7MDENG/bPxRfiCY", "zq9Lp2Vt4K")}`,
		],
		["github-token", `token ${k("gh", "p_", body)}`],
		["github-token", `t=${k("github", "_pat_", body)}`],
		["slack-token", `hook ${k("xo", "xb-", "1234567890-abcdefghij")}`],
		["stripe-live-key", `stripe ${k("sk", "_live_", body)}`],
		[
			"google-api-key",
			`maps ${k("AI", "za", "SyD3x9Kq7Lm2Np8Rt5Vw1Zb4Cf6Hj0Gk", "Q2a")}`,
		],
		["anthropic-key", `ant ${k("sk-", "ant-", body)}`],
		["openai-key", `oai ${k("sk-", "proj-", body)}`],
		[
			"jwt",
			`auth ${k("eyJ", "hbGciOiJIUzI1NiJ9")}.${k("eyJ", "zdWIiOiIxMjM0NTY3ODkwIn0")}.${k("dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U")}`,
		],
		["url-password", "DATABASE_URL: postgres://app:Xk82hfQ9zP@db:5432/app"],
		["generic-secret", 'DB_PASSWORD: "Xk82hfQ9zPqL"'],
	])("finds %s", (rule, text) => {
		expect(rulesIn(text)).toContain(rule);
	});

	it("finds a private key block and reports its first line", () => {
		const pem = [
			"",
			k("-----BEGIN ", "RSA PRIVATE KEY-----"),
			"MIIEowIBAAKCAQEA1b2c3d4",
			k("-----END ", "RSA PRIVATE KEY-----"),
		].join("\n");
		const [hit] = findHardcodedSecrets(pem, "id_rsa");
		expect(hit?.rule).toBe("private-key");
		expect(hit?.line).toBe(2);
		expect(hit?.value.split("\n")).toHaveLength(3);
	});

	it("reports line, column and a masked preview", () => {
		const token = k("gh", "p_", body);
		const [hit] = findHardcodedSecrets(`a: 1\n  token: ${token}`, "x.yml");
		expect(hit).toMatchObject({ line: 2, column: 10, value: token });
		expect(hit?.preview).toBe("ghp_••••");
		expect(hit?.preview).not.toContain(body);
	});

	it.each([
		'DB_PASSWORD: "changeme"',
		"DB_PASSWORD: ${DB_PASSWORD}",
		"DB_PASSWORD: $DB_PASSWORD",
		"API_KEY=${{secret.API_KEY}}",
		"API_KEY=${{project.API_KEY}}",
		'api_key = "your_api_key_here"',
		'password: "<password>"',
		'token: "xxxxxxxxxxxx"',
		"secret: example-secret-value",
		'password = "dummy-password1"',
		'password: ""',
		'SECRET_KEY: "test"',
		k("key: ", "AKIA", "IOSFODNN7EXAMPLE"),
		"password: aaaaaaaaaa",
	])("ignores placeholder %s", (text) => {
		expect(findHardcodedSecrets(text, "config.yml")).toEqual([]);
	});

	it("ignores unquoted code expressions in source files", () => {
		expect(rulesIn("const token = getToken(user);", "a.ts")).toEqual([]);
		expect(rulesIn("password = settings.DB_PASSWORD", "a.py")).toEqual([]);
	});

	it("does not double-report a provider key as generic", () => {
		expect(rulesIn(`API_KEY="${k("sk-", "ant-", body)}"`, ".env")).toEqual([
			"anthropic-key",
		]);
	});
});

describe("helpers", () => {
	it("treats references and empty values as placeholders", () => {
		expect(isPlaceholder("")).toBe(true);
		expect(isPlaceholder("${FOO}")).toBe(true);
		expect(isPlaceholder("Zq81Lm2Xp9")).toBe(false);
	});

	it("names the variable from the assignment or the rule", () => {
		const text = 'stripeApiKey: "Xk82hfQ9zPqL"';
		const [hit] = findHardcodedSecrets(text, "c.yml");
		expect(hit && assignedName(text, hit)).toBe("stripeApiKey");
		expect(suggestVariableName("generic-secret", "stripeApiKey")).toBe(
			"STRIPE_API_KEY",
		);
		expect(suggestVariableName("openai-key", null)).toBe("OPENAI_API_KEY");
	});

	it("knows where to rotate provider keys", () => {
		expect(rotationUrl("github-token")).toContain("github.com");
		expect(rotationUrl("generic-secret")).toBeUndefined();
	});
});
