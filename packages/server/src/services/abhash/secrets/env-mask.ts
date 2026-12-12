import { TRPCError } from "@trpc/server";
import { MASK } from "../agents/redact";

export const MASKED_ENV_VALUE = MASK;

export const ENV_FIELDS = [
	"env",
	"previewEnv",
	"buildArgs",
	"buildSecrets",
	"previewBuildArgs",
	"previewBuildSecrets",
] as const;

export type EnvField = (typeof ENV_FIELDS)[number];

/** Row ids that mark an object as a service, project or environment row. */
const ROW_KEYS = [
	"applicationId",
	"composeId",
	"postgresId",
	"mysqlId",
	"mariadbId",
	"mongoId",
	"redisId",
	"libsqlId",
	"environmentId",
	"projectId",
];

type EnvBlock =
	| { kind: "entry"; key: string; value: string; raw: string }
	| { kind: "other"; raw: string };

const closingQuote = (value: string, quote: string) => {
	for (let i = 1; i < value.length; i++) {
		if (value[i] === "\\" && quote === '"') {
			i++;
			continue;
		}
		if (value[i] === quote) return i;
	}
	return -1;
};

/**
 * Splits env text into entries and everything else (comments, blanks), so a
 * quoted value spanning several lines (a PEM key) stays one entry and is
 * masked or restored as a whole.
 */
export const parseEnvBlocks = (text: string): EnvBlock[] => {
	const lines = text.split("\n");
	const blocks: EnvBlock[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		const trimmed = line.trimStart();
		const eq = line.indexOf("=");
		if (!trimmed || trimmed.startsWith("#") || eq <= 0) {
			blocks.push({ kind: "other", raw: line });
			continue;
		}
		const key = line
			.slice(0, eq)
			.trim()
			.replace(/^export\s+/, "");
		let value = line.slice(eq + 1);
		let raw = line;
		const lead = value.trimStart();
		const quote = lead[0];
		if ((quote === '"' || quote === "'") && closingQuote(lead, quote) === -1) {
			let j = i + 1;
			while (j < lines.length) {
				raw += `\n${lines[j]}`;
				value += `\n${lines[j]}`;
				if ((lines[j] ?? "").includes(quote)) break;
				j++;
			}
			i = Math.min(j, lines.length - 1);
		}
		blocks.push({ kind: "entry", key, value: value.trim(), raw });
	}
	return blocks;
};

const isReference = (value: string) => value.startsWith("${{");

/** Keeps names, comments and `${{...}}` references; every real value becomes the mask. */
export const maskEnvValues = (text: string) =>
	parseEnvBlocks(text)
		.map((block) => {
			if (block.kind === "other") return block.raw;
			if (isReference(block.value)) return block.raw;
			const eq = block.raw.indexOf("=");
			return `${block.raw.slice(0, eq)}=${MASK}`;
		})
		.join("\n");

export const hasMaskedValue = (text: string) =>
	parseEnvBlocks(text).some(
		(block) => block.kind === "entry" && block.value === MASK,
	);

/**
 * Writing back text whose values were masked: a line still holding the mask
 * keeps the stored value for that name, so saving without the reveal right
 * never wipes anything.
 */
export const mergeMaskedEnv = (next: string, current: string | null) => {
	if (!hasMaskedValue(next)) return next;
	const stored = new Map<string, string>();
	for (const block of parseEnvBlocks(current ?? "")) {
		if (block.kind === "entry") stored.set(block.key, block.raw);
	}
	return parseEnvBlocks(next)
		.map((block) => {
			if (block.kind === "other" || block.value !== MASK) return block.raw;
			const original = stored.get(block.key);
			if (original === undefined) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: `${block.key} has no stored value to keep. Give it a value.`,
				});
			}
			return original;
		})
		.join("\n");
};

export const hasMaskedFields = (data: object) =>
	ENV_FIELDS.some((field) => {
		const value = (data as Record<string, unknown>)[field];
		return typeof value === "string" && hasMaskedValue(value);
	});

/** Restores masked lines in every env-like field of an update from the stored row. */
export const keepMaskedFields = <T extends object>(
	data: T,
	current: Partial<Record<EnvField, string | null>> | undefined | null,
): T => {
	const out = { ...data } as Record<string, unknown>;
	for (const field of ENV_FIELDS) {
		const value = out[field];
		if (typeof value === "string") {
			out[field] = mergeMaskedEnv(value, current?.[field] ?? null);
		}
	}
	return out as T;
};

const MAX_DEPTH = 10;

const isRow = (value: Record<string, unknown>) =>
	ROW_KEYS.some((key) => typeof value[key] === "string");

const walk = (value: unknown, depth: number): unknown => {
	if (value === null || typeof value !== "object" || depth > MAX_DEPTH) {
		return value;
	}
	if (value instanceof Date) return value;
	if (Array.isArray(value)) return value.map((item) => walk(item, depth + 1));
	const record = value as Record<string, unknown>;
	const row = isRow(record);
	const out: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(record)) {
		out[key] =
			row &&
			typeof item === "string" &&
			(ENV_FIELDS as readonly string[]).includes(key)
				? maskEnvValues(item)
				: walk(item, depth + 1);
	}
	return out;
};

/**
 * Masks variable values on every service, project and environment row in a
 * response. Values reach the browser only through the audited reveal call.
 */
export const maskEnvInRows = <T>(data: T): T => walk(data, 0) as T;

export const restoreMaskedValues = async <T extends object>(
	data: T,
	loadCurrent: () => Promise<
		Partial<Record<EnvField, string | null>> | undefined | null
	>,
): Promise<T> =>
	hasMaskedFields(data) ? keepMaskedFields(data, await loadCurrent()) : data;
