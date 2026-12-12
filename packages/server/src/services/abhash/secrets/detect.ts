import { createHash } from "node:crypto";
import { MASK } from "../agents/redact";

export type HardcodedSecret = {
	line: number;
	column: number;
	rule: string;
	preview: string;
	value: string;
};

type Rule = {
	id: string;
	label: string;
	pattern: RegExp;
	variable: string;
	rotateUrl?: string;
};

const RULES: Rule[] = [
	{
		id: "private-key",
		label: "Private key",
		pattern:
			/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z]+ )*PRIVATE KEY-----/g,
		variable: "PRIVATE_KEY",
	},
	{
		id: "aws-access-key-id",
		label: "AWS access key ID",
		pattern: /\b((?:AKIA|ASIA)[A-Z0-9]{16})\b/g,
		variable: "AWS_ACCESS_KEY_ID",
		rotateUrl: "https://console.aws.amazon.com/iam/home#/security_credentials",
	},
	{
		id: "aws-secret-access-key",
		label: "AWS secret access key",
		pattern:
			/aws_?secret_?access_?key["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi,
		variable: "AWS_SECRET_ACCESS_KEY",
		rotateUrl: "https://console.aws.amazon.com/iam/home#/security_credentials",
	},
	{
		id: "github-token",
		label: "GitHub token",
		pattern:
			/\b((?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g,
		variable: "GITHUB_TOKEN",
		rotateUrl: "https://github.com/settings/tokens",
	},
	{
		id: "slack-token",
		label: "Slack token",
		pattern: /\b(xox[abposr]-[A-Za-z0-9-]{10,})/g,
		variable: "SLACK_TOKEN",
		rotateUrl: "https://api.slack.com/apps",
	},
	{
		id: "stripe-live-key",
		label: "Stripe live key",
		pattern: /\b((?:sk|rk)_live_[A-Za-z0-9]{16,})/g,
		variable: "STRIPE_SECRET_KEY",
		rotateUrl: "https://dashboard.stripe.com/apikeys",
	},
	{
		id: "google-api-key",
		label: "Google API key",
		pattern: /\b(AIza[0-9A-Za-z_-]{35})/g,
		variable: "GOOGLE_API_KEY",
		rotateUrl: "https://console.cloud.google.com/apis/credentials",
	},
	{
		id: "anthropic-key",
		label: "Anthropic API key",
		pattern: /\b(sk-ant-[A-Za-z0-9_-]{20,})/g,
		variable: "ANTHROPIC_API_KEY",
		rotateUrl: "https://console.anthropic.com/settings/keys",
	},
	{
		id: "openai-key",
		label: "OpenAI API key",
		pattern: /\b(sk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{20,})/g,
		variable: "OPENAI_API_KEY",
		rotateUrl: "https://platform.openai.com/api-keys",
	},
	{
		id: "jwt",
		label: "JSON web token",
		pattern:
			/\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,
		variable: "JWT_TOKEN",
	},
	{
		id: "url-password",
		label: "Password in a URL",
		pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/"'`]+:([^\s@/"'`]{4,})@/gi,
		variable: "DATABASE_URL_PASSWORD",
	},
];

const GENERIC: Rule = {
	id: "generic-secret",
	label: "Password or token",
	pattern:
		/\b([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api_?key|apikey|access_?key|private_?key|passphrase|client_?secret)[A-Za-z0-9_]*)["']?\s*[:=]\s*(["'`]?)([^\s"'`#,;]{8,})\2/gi,
	variable: "SECRET",
};

const RULE_BY_ID = new Map([...RULES, GENERIC].map((rule) => [rule.id, rule]));

export const secretRuleLabel = (rule: string) =>
	RULE_BY_ID.get(rule)?.label ?? rule;

export const rotationUrl = (rule: string) => RULE_BY_ID.get(rule)?.rotateUrl;

const PLACEHOLDER_WORDS =
	/(example|changeme|change_me|change-me|placeholder|dummy|sample|xxxx|redacted|your[_-]|<[^>]*>|\.\.\.|•)/i;
const PLACEHOLDER_EXACT =
	/^(test|testing|secret|password|passwd|token|null|none|nil|undefined|true|false|todo|tbd|admin|root|default|\*+|x+)$/i;

export const isPlaceholder = (value: string) => {
	const v = value.trim().replace(/^["'`]|["'`]$/g, "");
	if (!v) return true;
	if (v.includes("${") || v.includes("{{") || /^\$[A-Za-z_]/.test(v))
		return true;
	if (/^%\(?[A-Za-z_]/.test(v)) return true;
	if (PLACEHOLDER_WORDS.test(v) || PLACEHOLDER_EXACT.test(v)) return true;
	return /^(test|dummy|fake|mock)[_-]/i.test(v);
};

const entropy = (value: string) => {
	const counts = new Map<string, number>();
	for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
	let bits = 0;
	for (const count of counts.values()) {
		const p = count / value.length;
		bits -= p * Math.log2(p);
	}
	return bits;
};

const CODE_FILE = /\.(m?[jt]sx?|cjs|py|go|rb|java|kt|php|rs|cs|swift)$/i;

const looksLikeCode = (value: string) =>
	/[()[\]]/.test(value) ||
	/^(process\.env|os\.|env\.|this\.|self\.|config\.|settings\.)/.test(value);

export const maskPreview = (value: string) =>
	`${value.replace(/\s+/g, " ").slice(0, 4)}${MASK}`;

export const fingerprint = (value: string) =>
	createHash("sha256").update(value).digest("hex").slice(0, 16);

export const suggestVariableName = (rule: string, key?: string | null) => {
	if (rule === GENERIC.id && key) {
		const name = key
			.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
			.replace(/[^A-Za-z0-9]+/g, "_")
			.replace(/^_+|_+$/g, "")
			.toUpperCase();
		if (/^[A-Z][A-Z0-9_]*$/.test(name)) return name;
	}
	return RULE_BY_ID.get(rule)?.variable ?? "SECRET";
};

const positionOf = (text: string, index: number) => {
	let line = 1;
	let lineStart = 0;
	for (let i = 0; i < index; i++) {
		if (text.charCodeAt(i) === 10) {
			line++;
			lineStart = i + 1;
		}
	}
	return { line, column: index - lineStart + 1 };
};

const collect = (text: string, filename: string): HardcodedSecret[] => {
	const found: (HardcodedSecret & { start: number; end: number })[] = [];
	const overlaps = (start: number, end: number) =>
		found.some((f) => start < f.end && end > f.start);
	for (const rule of RULES) {
		for (const match of text.matchAll(rule.pattern)) {
			const value = match[1] ?? match[0];
			const start = (match.index ?? 0) + match[0].lastIndexOf(value);
			const end = start + value.length;
			if (overlaps(start, end) || isPlaceholder(value)) continue;
			found.push({
				...positionOf(text, start),
				rule: rule.id,
				preview: maskPreview(value),
				value,
				start,
				end,
			});
		}
	}
	const isCode = CODE_FILE.test(filename);
	for (const match of text.matchAll(GENERIC.pattern)) {
		const [, , quote = "", value = ""] = match;
		if (isCode && !quote) continue;
		if (looksLikeCode(value) || isPlaceholder(value)) continue;
		if (entropy(value) < 3 || /^\d+$/.test(value)) continue;
		const start = (match.index ?? 0) + match[0].lastIndexOf(value);
		const end = start + value.length;
		if (overlaps(start, end)) continue;
		found.push({
			...positionOf(text, start),
			rule: GENERIC.id,
			preview: maskPreview(value),
			value,
			start,
			end,
		});
	}
	return found
		.sort((a, b) => a.start - b.start)
		.map(({ start: _s, end: _e, ...rest }) => rest);
};

/**
 * Every scan in the app goes through this one function, so the rule set can
 * be swapped for another scanner without touching the call sites.
 */
export const findHardcodedSecrets = (
	text: string,
	filename: string,
): HardcodedSecret[] => collect(text, filename);

/** The name a value is assigned to on its line, like `API_KEY` in `API_KEY: "..."`. */
export const assignedName = (text: string, hit: HardcodedSecret) => {
	const lineText = text.split("\n")[hit.line - 1] ?? "";
	const before = lineText.slice(0, hit.column - 1);
	return (
		before.match(/([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*[:=]\s*["'`]?$/)?.[1] ??
		null
	);
};
