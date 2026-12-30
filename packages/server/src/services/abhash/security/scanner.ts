import { createHash, createHmac } from "node:crypto";

export type Severity = "critical" | "high" | "medium" | "low";

export const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low"];

export type LeakRule = {
	id: string;
	name: string;
	severity: Severity;
	/** The secret is capture group 1 when there is one, else the whole match. */
	pattern: RegExp;
	/** What a hit looks like, already masked: safe to show anywhere. */
	example: string;
	/** Extra check on the secret, for shapes that also match harmless text. */
	accept?: (secret: string, match: RegExpExecArray) => boolean;
};

export type LeakHit = {
	rule: string;
	ruleName: string;
	severity: Severity;
	/** 1-based line in the scanned text. */
	line: number;
	preview: string;
	fingerprint: string;
};

/** Bits per character. Random base64 sits near 6, English words near 3. */
export const shannonEntropy = (value: string): number => {
	if (!value) return 0;
	const counts = new Map<string, number>();
	for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
	let entropy = 0;
	for (const count of counts.values()) {
		const p = count / value.length;
		entropy -= p * Math.log2(p);
	}
	return entropy;
};

const PLACEHOLDER_WORDS =
	/(x{3,}|\*{3,}|•{2,}|example|change[_-]?me|placeholder|your[_-]?|dummy|redacted|sample|replace|insert|fake|<[^>]*>|todo)/i;

/** Values that stand in for a secret rather than being one. */
export const isPlaceholder = (value: string): boolean => {
	const v = value.trim();
	if (!v) return true;
	if (
		/\$\{\{|\{\{|\$\{|^\$[A-Za-z_]|%[A-Za-z_]+%|process\.env|os\.environ|getenv/i.test(
			v,
		)
	)
		return true;
	if (PLACEHOLDER_WORDS.test(v)) return true;
	if (/^(.)\1+$/.test(v)) return true;
	if (/^(?:0123456789|1234567890|abcdef)/i.test(v)) return true;
	return false;
};

const GENERIC_MIN_LENGTH = 10;
const GENERIC_MIN_ENTROPY = 3.5;

const highEntropy = (secret: string) =>
	secret.length >= GENERIC_MIN_LENGTH &&
	shannonEntropy(secret) >= GENERIC_MIN_ENTROPY &&
	/[0-9]/.test(secret) &&
	/[A-Za-z]/.test(secret);

const decodesToJson = (part: string) => {
	try {
		const text = Buffer.from(part, "base64url").toString("utf8");
		return text.startsWith("{") && JSON.parse(text) !== null;
	} catch {
		return false;
	}
};

export const LEAK_RULES: LeakRule[] = [
	{
		id: "private-key",
		name: "Private key",
		severity: "critical",
		pattern:
			/-----BEGIN ((?:[A-Z0-9]+ )*)PRIVATE KEY(?: BLOCK)?-----([\s\S]{0,6000}?)(?:-----END|$)/g,
		example: "-----BEGIN … PRIVATE KEY-----",
		accept: (_secret, match) =>
			(match[2] ?? "").replace(/\s/g, "").length >= 40,
	},
	{
		id: "github-token",
		name: "GitHub token",
		severity: "critical",
		pattern: /\b(gh[pousr]_[A-Za-z0-9]{36,251})\b/g,
		example: "ghp_…a1b2",
	},
	{
		id: "github-fine-grained",
		name: "GitHub fine-grained token",
		severity: "critical",
		pattern: /\b(github_pat_[A-Za-z0-9_]{50,251})\b/g,
		example: "github_pat_…a1b2",
	},
	{
		id: "aws-secret-key",
		name: "AWS secret access key",
		severity: "critical",
		pattern:
			/(?:aws_?secret_?access_?key|aws_?secret_?key|secretaccesskey)["']?\s*[:=]\s*["']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+])/gi,
		example: "wJal…EKEY",
	},
	{
		id: "aws-access-key-id",
		name: "AWS access key ID",
		severity: "high",
		pattern: /\b((?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16})\b/g,
		example: "AKIA…MPLE",
	},
	{
		id: "gcp-service-account",
		name: "Google Cloud service account key",
		severity: "critical",
		pattern: /"private_key_id"\s*:\s*"([a-f0-9]{40})"/g,
		example: "private_key_id …9f3c",
	},
	{
		id: "gcp-api-key",
		name: "Google API key",
		severity: "high",
		pattern: /\b(AIza[0-9A-Za-z_-]{35})(?![0-9A-Za-z_-])/g,
		example: "AIza…x9Q0",
	},
	{
		id: "azure-storage-key",
		name: "Azure storage account key",
		severity: "critical",
		pattern: /AccountKey=([A-Za-z0-9+/]{86}==)/g,
		example: "AccountKey=…Qw==",
	},
	{
		id: "stripe-live-key",
		name: "Stripe live key",
		severity: "critical",
		pattern: /\b((?:sk|rk)_live_[A-Za-z0-9]{20,247})\b/g,
		example: "sk_live_…a1b2",
	},
	{
		id: "slack-token",
		name: "Slack token",
		severity: "high",
		pattern: /\b(xox[abposre]-[A-Za-z0-9-]{10,250})/g,
		example: "xoxb-…a1b2",
	},
	{
		id: "slack-webhook",
		name: "Slack webhook",
		severity: "high",
		pattern:
			/(https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]{20,})/g,
		example: "https://hooks.slack.com/…a1b2",
	},
	{
		id: "twilio-api-key",
		name: "Twilio API key",
		severity: "high",
		pattern: /\b(SK[0-9a-f]{32})\b/g,
		example: "SK…a1b2",
	},
	{
		id: "sendgrid-key",
		name: "SendGrid API key",
		severity: "critical",
		pattern: /\b(SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/g,
		example: "SG.…a1b2",
	},
	{
		id: "anthropic-key",
		name: "Anthropic API key",
		severity: "critical",
		pattern: /\b(sk-ant-[A-Za-z0-9]{3,8}-[A-Za-z0-9_-]{40,})/g,
		example: "sk-ant-…a1b2",
	},
	{
		id: "openai-key",
		name: "OpenAI API key",
		severity: "critical",
		pattern:
			/\b(sk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}|sk-(?!ant-)(?:proj-|svcacct-|admin-)[A-Za-z0-9_-]{40,})/g,
		example: "sk-proj-…a1b2",
	},
	{
		id: "npm-token",
		name: "npm token",
		severity: "critical",
		pattern: /\b(npm_[A-Za-z0-9]{36})\b/g,
		example: "npm_…a1b2",
	},
	{
		id: "discord-bot-token",
		name: "Discord bot token",
		severity: "high",
		pattern:
			/\b([MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,40})\b/g,
		example: "MTE…a1b2",
	},
	{
		id: "discord-webhook",
		name: "Discord webhook",
		severity: "high",
		pattern:
			/(https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{60,})/g,
		example: "https://discord.com/api/webhooks/…a1b2",
	},
	{
		id: "dokploy-api-key",
		name: "Dokploy API key",
		severity: "critical",
		pattern: /\b(dkp_[A-Za-z0-9_]{16,})/g,
		example: "dkp_…a1b2",
	},
	{
		id: "jwt",
		name: "Signed JWT",
		severity: "medium",
		pattern:
			/\b(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,})/g,
		example: "eyJ…a1b2",
		accept: (secret) => {
			const [header = "", payload = ""] = secret.split(".");
			return decodesToJson(header) && decodesToJson(payload);
		},
	},
	{
		id: "generic-secret",
		name: "Password or secret in code",
		severity: "medium",
		// The value must be on the same line. Across lines, an empty `TOKEN:` in a
		// CI log took the next line's timestamp for its value.
		pattern:
			/\b[A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api_?key|apikey|access_?key|auth_?key|private_?key|x-api-key)[A-Za-z0-9_]*["']?[^\S\r\n]*(?::=|=>|[:=])[^\S\r\n]*["'`]?([^\s"'`,;)}\]]{10,200})/gi,
		example: "password=…a1b2",
		accept: (secret) =>
			highEntropy(secret) && !/^(?:true|false|null|none)$/i.test(secret),
	},
];

const PREFIX =
	/^(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|https:\/\/[^/]+\/|[A-Za-z]{2,4}[_-](?:live_|ant-|proj-|pat_)?|github_pat_|SG\.|AKIA|ASIA|AIza|eyJ|SK)/;

/** First recognisable prefix, an ellipsis and the last four characters. */
export const maskSecret = (secret: string): string => {
	if (secret.startsWith("-----BEGIN")) {
		const header = secret.match(/^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/)?.[0];
		return header
			? header.replace(/BEGIN [A-Z0-9 ]*PRIVATE/, "BEGIN … PRIVATE")
			: "-----BEGIN … PRIVATE KEY-----";
	}
	if (secret.length < 12) return `…${secret.slice(-2)}`;
	const prefix = secret.match(PREFIX)?.[0] ?? "";
	return `${prefix}…${secret.slice(-4)}`;
};

const DEFAULT_FINGERPRINT_KEY = "dokploy:leak-fingerprint:v1";

/** Keyed, so a stored fingerprint can't be checked against guessed passwords offline. */
export const fingerprintSecret = (
	rule: string,
	secret: string,
	key: string = DEFAULT_FINGERPRINT_KEY,
): string =>
	createHmac("sha256", key)
		.update(`${rule}\0${secret.trim()}`)
		.digest("hex")
		.slice(0, 32);

export const hashText = (text: string) =>
	createHash("sha256").update(text).digest("hex").slice(0, 16);

const lineStarts = (text: string) => {
	const starts = [0];
	for (let i = 0; i < text.length; i++)
		if (text[i] === "\n") starts.push(i + 1);
	return starts;
};

const lineAt = (starts: number[], index: number) => {
	let lo = 0;
	let hi = starts.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if ((starts[mid] ?? 0) <= index) lo = mid;
		else hi = mid - 1;
	}
	return lo + 1;
};

/**
 * Finds credentials in text. Returns where and what kind, a masked preview
 * and a fingerprint; never the secret. One hit per secret per text, and a
 * span already claimed by an earlier, more specific rule is not reported again.
 */
export const scanText = (
	text: string,
	options: { fingerprintKey?: string; rules?: LeakRule[] } = {},
): LeakHit[] => {
	if (!text) return [];
	const starts = lineStarts(text);
	const claimed: Array<[number, number]> = [];
	const seen = new Set<string>();
	const hits: LeakHit[] = [];
	for (const rule of options.rules ?? LEAK_RULES) {
		const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
		let match: RegExpExecArray | null = pattern.exec(text);
		while (match) {
			const whole = match[0];
			const secret = rule.id === "private-key" ? whole : (match[1] ?? whole);
			const offset =
				match.index + (rule.id === "private-key" ? 0 : whole.indexOf(secret));
			const end = offset + secret.length;
			const overlaps = claimed.some(([a, b]) => offset < b && end > a);
			if (
				!overlaps &&
				!(rule.id !== "private-key" && isPlaceholder(secret)) &&
				(!rule.accept || rule.accept(secret, match))
			) {
				const fingerprint = fingerprintSecret(
					rule.id,
					secret,
					options.fingerprintKey,
				);
				claimed.push([offset, end]);
				if (!seen.has(fingerprint)) {
					seen.add(fingerprint);
					hits.push({
						rule: rule.id,
						ruleName: rule.name,
						severity: rule.severity,
						line: lineAt(starts, offset),
						preview: maskSecret(secret),
						fingerprint,
					});
				}
			}
			if (whole.length === 0) pattern.lastIndex++;
			match = pattern.exec(text);
		}
	}
	return hits.sort((a, b) => a.line - b.line);
};

export type AddedLines = {
	file: string;
	lines: Array<{ line: number; text: string }>;
};

/**
 * Lines a unified diff adds, with their line numbers in the new file.
 * GitHub's compare API gives each file's patch without the file headers.
 */
export const addedLines = (
	patch: string,
): Array<{ line: number; text: string }> => {
	const out: Array<{ line: number; text: string }> = [];
	let next = 0;
	for (const raw of patch.split("\n")) {
		const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
		if (hunk) {
			next = Number(hunk[1]);
			continue;
		}
		if (next === 0 || raw.startsWith("+++") || raw.startsWith("---")) continue;
		if (raw.startsWith("+")) {
			out.push({ line: next, text: raw.slice(1) });
			next++;
		} else if (raw.startsWith(" ")) {
			next++;
		} else if (raw === "") {
			// A blank context line can lose its leading space in transit.
			next++;
		}
	}
	return out;
};

/**
 * Scans only what a file's patch adds. Added lines are joined so a key that
 * spans lines (a PEM block) is still seen, then hits map back to the file's
 * own line numbers.
 */
export const scanPatch = (
	patch: string,
	options: { fingerprintKey?: string } = {},
): LeakHit[] => {
	const lines = addedLines(patch);
	if (lines.length === 0) return [];
	const hits = scanText(lines.map((l) => l.text).join("\n"), options);
	return hits.map((hit) => ({
		...hit,
		line: lines[hit.line - 1]?.line ?? hit.line,
	}));
};
