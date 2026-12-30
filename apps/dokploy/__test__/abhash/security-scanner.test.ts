import {
	addedLines,
	isPlaceholder,
	LEAK_RULES,
	maskSecret,
	scanPatch,
	scanText,
	shannonEntropy,
} from "@dokploy/server/services/abhash/security/scanner";
import { describe, expect, it } from "vitest";

// Built at runtime so this file never holds a string that looks like a real key.
const rand = (
	length: number,
	alphabet = "aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW0xYz",
) => {
	let out = "";
	let seed = length * 7919;
	for (let i = 0; i < length; i++) {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		out += alphabet[seed % alphabet.length];
	}
	return out;
};
const hex = (length: number) => rand(length, "0123456789abcdef");
const upper = (length: number) =>
	rand(length, "ABCDEFGHJKLMNPQRSTUVWXYZ234567");
const b64 = (length: number) =>
	rand(length, "aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW0xYz+/");

const jwtPart = (value: object) =>
	Buffer.from(JSON.stringify(value)).toString("base64url");

const POSITIVES: Record<string, string> = {
	"private-key": `${"-----BEGIN "}RSA PRIVATE KEY-----\n${b64(64)}\n${b64(64)}\n-----END RSA PRIVATE KEY-----`,
	"github-token": `token = "${"gh"}p_${rand(36)}"`,
	"github-fine-grained": `${"github"}_pat_${rand(22)}_${rand(59)}`,
	"aws-secret-key": `aws_secret_access_key = ${b64(40)}`,
	"aws-access-key-id": `key ${"AK"}IA${upper(16)}`,
	"gcp-service-account": `"private_key_id": "${hex(40)}",`,
	"gcp-api-key": `${"AI"}za${rand(35)}`,
	"azure-storage-key": `DefaultEndpointsProtocol=https;AccountName=acct;${"Account"}Key=${b64(86)}==;`,
	"stripe-live-key": `${"sk"}_live_${rand(24)}`,
	"slack-token": `${"xo"}xb-${rand(12)}-${rand(24)}`,
	"slack-webhook": `${"https://hooks.slack"}.com/services/T${upper(8)}/B${upper(8)}/${rand(24)}`,
	"twilio-api-key": `${"S"}K${hex(32)}`,
	"sendgrid-key": `${"S"}G.${rand(22)}.${rand(43)}`,
	"anthropic-key": `${"sk-"}ant-api03-${rand(90)}`,
	"openai-key": `${"sk-"}proj-${rand(48)}`,
	"npm-token": `${"np"}m_${rand(36)}`,
	"discord-bot-token": `M${rand(25)}.${rand(6)}.${rand(30)}`,
	"discord-webhook": `${"https://discord"}.com/api/webhooks/123456789012345678/${rand(68)}`,
	"dokploy-api-key": `x-api-key: ${"dk"}p_agent_${rand(32)}`,
	jwt: `Authorization ${jwtPart({ alg: "HS256", typ: "JWT" })}.${jwtPart({ sub: "1234567890", name: "someone" })}.${rand(43)}`,
	"generic-secret": `DB_PASSWORD=${rand(20)}`,
};

describe("leak rules", () => {
	it("has a true-positive fixture for every rule", () => {
		expect(Object.keys(POSITIVES).sort()).toEqual(
			LEAK_RULES.map((r) => r.id).sort(),
		);
	});

	for (const rule of LEAK_RULES) {
		it(`finds ${rule.id}`, () => {
			const text = `first line\n${POSITIVES[rule.id]}\nlast line`;
			const hits = scanText(text);
			const hit = hits.find((h) => h.rule === rule.id);
			expect(hit, `${rule.id} in ${JSON.stringify(hits)}`).toBeDefined();
			expect(hit?.line).toBe(2);
			expect(hit?.severity).toBe(rule.severity);
			expect(hit?.preview).toContain("…");
		});
	}

	it("never puts the secret in the preview", () => {
		for (const [id, text] of Object.entries(POSITIVES)) {
			for (const hit of scanText(text)) {
				if (id === "private-key") continue;
				expect(hit.preview.length).toBeLessThan(40);
			}
		}
	});

	it("ignores placeholders", () => {
		const negatives = [
			`token = "${"gh"}p_${"x".repeat(36)}"`,
			"password=changeme123456",
			"API_KEY=${{ secrets.API_KEY }}",
			"SECRET_KEY=${SECRET_KEY_FROM_ENV}",
			"password: your_password_here",
			"aws_secret_access_key = EXAMPLEKEYEXAMPLEKEYEXAMPLEKEYEXAMPLEKEY",
			`${"sk"}_live_${"x".repeat(24)}`,
			"token: <your-token>",
			"api_key = process.env.API_KEY",
			"password = 'aaaaaaaaaaaaaaaa'",
			"secret_name: database-password-for-production",
			`-----BEGIN ${"OPENSSH"} PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----`,
		];
		for (const text of negatives) {
			expect(scanText(text), text).toEqual([]);
		}
	});

	it("dedupes the same key and lets a specific rule win over the generic one", () => {
		const key = `${"gh"}p_${rand(36)}`;
		const hits = scanText(`GITHUB_TOKEN=${key}\nagain=${key}`);
		expect(hits).toHaveLength(1);
		expect(hits[0]?.rule).toBe("github-token");
	});

	it("fingerprints with a key", () => {
		const text = POSITIVES["github-token"] ?? "";
		const a = scanText(text, { fingerprintKey: "one" })[0];
		const b = scanText(text, { fingerprintKey: "two" })[0];
		expect(a?.fingerprint).not.toBe(b?.fingerprint);
		expect(scanText(text, { fingerprintKey: "one" })[0]?.fingerprint).toBe(
			a?.fingerprint,
		);
	});

	it("measures entropy and spots placeholders", () => {
		expect(shannonEntropy("aaaa")).toBe(0);
		expect(shannonEntropy(rand(32))).toBeGreaterThan(3.5);
		expect(isPlaceholder("${{ secrets.X }}")).toBe(true);
		expect(isPlaceholder(rand(20))).toBe(false);
		expect(maskSecret(`${"gh"}p_abcdefghijklmnopqrstuvwxyz1234567890`)).toBe(
			`${"gh"}p_…7890`,
		);
	});
});

describe("diff line mapping", () => {
	const patch = [
		"@@ -1,3 +1,4 @@",
		" line one",
		"-removed",
		"+added two",
		" line three",
		"+added four",
		"@@ -20,2 +21,3 @@ function x() {",
		" context 21",
		`+const token = "${"gh"}p_${rand(36)}";`,
		" context 23",
	].join("\n");

	it("numbers added lines as in the new file", () => {
		expect(addedLines(patch)).toEqual([
			{ line: 2, text: "added two" },
			{ line: 4, text: "added four" },
			{ line: 22, text: expect.stringContaining("const token") },
		]);
	});

	it("reports a hit on the new file's line", () => {
		const hits = scanPatch(patch);
		expect(hits).toHaveLength(1);
		expect(hits[0]?.line).toBe(22);
	});

	it("ignores keys on removed lines", () => {
		expect(
			scanPatch(`@@ -1,1 +1,1 @@\n-${POSITIVES["npm-token"]}\n+nothing here`),
		).toEqual([]);
	});
});

describe("empty values in CI logs", () => {
	it("does not take the next line's timestamp for the value", () => {
		const log = [
			"2026-12-29T10:59:29.1214352Z   S3_ACCESS_KEY: ",
			"2026-12-29T10:59:29.1214536Z   S3_SECRET_KEY:",
			"2026-12-29T10:59:29.1214720Z   SITE_NAME: shop",
		].join("\n");
		expect(scanText(log)).toEqual([]);
	});

	it("still finds a value on the same line", () => {
		const log = `2026-12-29T10:59:29.1214352Z   SMTP_PASSWORD: ${rand(24)}`;
		expect(scanText(log)).toHaveLength(1);
	});

	it("skips the change-me value of an example file", () => {
		expect(scanText("AUTH_SECRET: change-me-openssl-rand-base64-32")).toEqual(
			[],
		);
	});
});
