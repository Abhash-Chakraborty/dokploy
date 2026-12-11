import type { Actor } from "./actor";

export const MASK = "••••";

/** Keys whose value is a credential and never belongs in an agent's reply. */
const SECRET_KEYS = new Set([
	"accessKey",
	"accessToken",
	"apiKey",
	"apiToken",
	"appPassword",
	"appToken",
	"authToken",
	"botToken",
	"clientSecret",
	"encryptionKey",
	"databasePassword",
	"databaseRootPassword",
	"decryptionPvk",
	"githubClientSecret",
	"githubPrivateKey",
	"githubWebhookSecret",
	"password",
	"passphrase",
	"privateKey",
	"refreshToken",
	"secret",
	"secretAccessKey",
	"secretKey",
	"sshPrivateKey",
	"token",
	"userKey",
	"webhookUrl",
]);

/**
 * Fields meant to hold a `${{secret.NAME}}` reference, which is safe to show.
 * They also accept a literal, and a literal is the secret itself.
 */
const REFERENCE_KEYS = new Set(["passwordRef", "secretRef", "tokenRef"]);
const PURE_REFERENCE = /^\$\{\{secret\.[A-Za-z0-9_]+\}\}$/;

export const maskUnlessReference = (value: string) =>
	!value || PURE_REFERENCE.test(value.trim()) ? value : MASK;

/** Keys holding `KEY=value` text, where the names stay but values go. */
const ENV_KEYS = new Set([
	"env",
	"previewEnv",
	"buildArgs",
	"buildSecrets",
	"previewBuildArgs",
	"previewBuildSecrets",
]);

const MAX_DEPTH = 8;

/**
 * Keeps variable names and `${{secret.X}}` references, masks real values, so
 * an agent can still see and edit which variables exist.
 */
export const maskEnvText = (text: string) =>
	text
		.split("\n")
		.map((line) => {
			const trimmed = line.trimStart();
			if (!trimmed || trimmed.startsWith("#")) return line;
			const eq = line.indexOf("=");
			if (eq === -1) return line;
			const name = line.slice(0, eq + 1);
			const value = line.slice(eq + 1).trim();
			return value.startsWith("${{") ? line : `${name}${MASK}`;
		})
		.join("\n");

/**
 * Field names that end in a credential word (`webhookSecret`, `dbPassword`,
 * `githubToken`) but aren't in the list above. Ids and references end in
 * other words, so `tokenId` and `secretRef` don't match.
 */
const SECRET_KEY_SHAPE =
	/(password|passwd|secret|token|apikey|secretkey|privatekey|passphrase|credentials)$/i;

const isSecretKey = (key: string) =>
	SECRET_KEYS.has(key) || SECRET_KEY_SHAPE.test(key);

const PRIVATE_KEY_BLOCK =
	/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;

/** Credentials with a recognisable shape, wherever they turn up in text. */
const TOKEN_SHAPES = [
	/\bgh[pousr]_[A-Za-z0-9]{20,}/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}/g,
	/\bglpat-[A-Za-z0-9_-]{20,}/g,
	/\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
	/\bsk-[A-Za-z0-9_-]{20,}/g,
	/\b[rs]k_(?:live|test)_[A-Za-z0-9]{10,}/g,
	/\bAIza[0-9A-Za-z_-]{35}/g,
	/\bnpm_[A-Za-z0-9]{30,}/g,
	/\bdkp_[A-Za-z0-9_]{16,}/g,
	/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
];

const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)([^\s@/]+)(@)/gi;
const AUTH_HEADER = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/g;
const SECRET_ASSIGNMENT =
	/\b([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api_?key|private_?key|access_?key|passphrase|credentials?)[A-Za-z0-9_]*)("?\s*[=:]\s*)("?)([^\s"',;&]+)/gi;

/**
 * Masks credentials inside free text: logs, command output, compose files,
 * error messages. Structure-aware masking can't reach these because the
 * secret is part of a longer string.
 */
export const redactText = (text: string) => {
	if (!text) return text;
	let out = text.replace(PRIVATE_KEY_BLOCK, `[private key ${MASK}]`);
	for (const shape of TOKEN_SHAPES) out = out.replace(shape, MASK);
	return out
		.replace(URL_CREDENTIALS, `$1${MASK}$3`)
		.replace(AUTH_HEADER, `$1 ${MASK}`)
		.replace(SECRET_ASSIGNMENT, (match, name, sep, quote, value: string) =>
			value.startsWith("${{") || value === MASK
				? match
				: `${name}${sep}${quote}${MASK}`,
		);
};

const redactValue = (
	value: unknown,
	key: string,
	depth: number,
	text: boolean,
): unknown => {
	if (value === null || value === undefined) return value;
	if (ENV_KEYS.has(key) && typeof value === "string") {
		return text ? redactText(maskEnvText(value)) : maskEnvText(value);
	}
	if (REFERENCE_KEYS.has(key) && typeof value === "string") {
		return maskUnlessReference(value);
	}
	if (text ? isSecretKey(key) : SECRET_KEYS.has(key)) {
		if (typeof value === "string") return value ? MASK : value;
		if (value && typeof value === "object") return MASK;
	}
	if (typeof value === "string") return text ? redactText(value) : value;
	// Past this depth nothing is walked, so with text masking on the whole
	// subtree is dropped rather than passed through unchecked.
	if (depth >= MAX_DEPTH)
		return text && typeof value === "object" ? MASK : value;
	if (Array.isArray(value)) {
		return value.map((item) => redactValue(item, key, depth + 1, text));
	}
	if (value instanceof Date) return value;
	if (typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			out[k] = redactValue(v, k, depth + 1, text);
		}
		return out;
	}
	return value;
};

/** The same masking for a person whose role may not read variables at a scope. */
export const redactSecrets = <T>(data: T): T => redactValue(data, "", 0, false) as T;

/**
 * Everything a tool hands the assistant's model goes through this, whoever
 * is signed in: field-level masking as for agents, plus credentials found
 * inside text. People still see real values in the dashboard.
 */
export const redactForAssistant = <T>(data: T): T =>
	redactValue(data, "", 0, true) as T;

/**
 * The model only ever saw `NAME=••••`, so when it writes the block back
 * those lines keep the value already stored instead of becoming the mask.
 */
export const restoreMaskedEnv = (next: string, current: string | null) => {
	const stored = new Map<string, string>();
	for (const line of (current ?? "").split("\n")) {
		const eq = line.indexOf("=");
		if (eq > 0 && !line.trimStart().startsWith("#")) {
			stored.set(line.slice(0, eq).trim(), line);
		}
	}
	return next
		.split("\n")
		.map((line) => {
			const eq = line.indexOf("=");
			if (eq <= 0 || line.slice(eq + 1).trim() !== MASK) return line;
			const name = line.slice(0, eq).trim();
			const original = stored.get(name);
			if (original === undefined) {
				throw new Error(
					`${name} has no stored value to keep; give it a real value or a \${{secret.NAME}} reference`,
				);
			}
			return original;
		})
		.join("\n");
};

/**
 * Applied to every response that leaves for an API key or agent. People keep
 * seeing values; the agent surface never has them, which is what makes an
 * agent key safe to hand out.
 */
export const redactForActor = <T>(data: T, actor?: Actor | null): T => {
	if (!actor || actor.type === "user" || actor.type === "system") return data;
	return redactValue(data, "", 0, false) as T;
};
