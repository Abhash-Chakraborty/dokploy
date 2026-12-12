export const MASKED_ENV_VALUE = "••••";

const SECRET_MARKER = /^#\s*dokploy:secret=(.*)$/;
const PAIR_START = /^(\s*)(export\s+)?([\w.-]+)(\s*=\s*)(.*)$/;
// Connection strings (DATABASE_URL, REDIS_URL, MONGO_URI) usually carry a password.
const SECRET_NAME =
	/(SECRET|TOKEN|PASSWORD|PASSWD|PASS|KEY|PRIVATE|CREDENTIAL|DSN|AUTH|SALT|COOKIE|(DATABASE|DB|REDIS|MONGO(DB)?|POSTGRES(QL)?|PG|MYSQL|MARIADB|AMQP|RABBITMQ|SMTP|BROKER|CONNECTION)_?(URL|URI|STRING))/i;

export type EnvQuote = '"' | "'" | "`" | "";

export type EnvPairRow = {
	kind: "pair";
	id: string;
	key: string;
	value: string;
	quote: EnvQuote;
	comment: string;
	raw: string;
	original: { key: string; value: string } | null;
};

export type EnvOtherRow = { kind: "other"; id: string; raw: string };

export type EnvRow = EnvPairRow | EnvOtherRow;

let rowSeq = 0;
const nextId = () => `row-${++rowSeq}`;

const closingQuoteIndex = (text: string, quote: string, from: number) => {
	for (let i = from; i < text.length; i++) {
		if (text[i] === "\\") {
			i++;
			continue;
		}
		if (text[i] === quote) return i;
	}
	return -1;
};

export const parseEnvRows = (text: string): EnvRow[] => {
	const rows: EnvRow[] = [];
	if (!text) return rows;
	const lines = text.split("\n");
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] as string;
		const match = PAIR_START.exec(line);
		if (!match || line.trimStart().startsWith("#")) {
			rows.push({ kind: "other", id: nextId(), raw: line });
			continue;
		}
		const key = match[3] as string;
		let rest = match[5] as string;
		const first = rest[0];
		if (first === '"' || first === "'" || first === "`") {
			let raw = line;
			let close = closingQuoteIndex(rest, first, 1);
			let j = i;
			while (close === -1 && j + 1 < lines.length) {
				j++;
				raw += `\n${lines[j]}`;
				rest += `\n${lines[j]}`;
				close = closingQuoteIndex(rest, first, 1);
			}
			if (close === -1) {
				rows.push({ kind: "other", id: nextId(), raw: line });
				continue;
			}
			i = j;
			const value = rest.slice(1, close);
			const tail = rest.slice(close + 1);
			const hash = tail.indexOf("#");
			rows.push({
				kind: "pair",
				id: nextId(),
				key,
				value,
				quote: first,
				comment: hash === -1 ? "" : tail.slice(hash).trimEnd(),
				raw,
				original: { key, value },
			});
			continue;
		}
		const hash = rest.indexOf("#");
		const value = (hash === -1 ? rest : rest.slice(0, hash)).trim();
		rows.push({
			kind: "pair",
			id: nextId(),
			key,
			value,
			quote: "",
			comment: hash === -1 ? "" : rest.slice(hash).trimEnd(),
			raw: line,
			original: { key, value },
		});
	}
	return rows;
};

const pickQuote = (value: string, preferred: EnvQuote): EnvQuote => {
	if (preferred && !value.includes(preferred)) return preferred;
	if (!/[\s#"'`\n]/.test(value) && value === value.trim()) return "";
	if (!value.includes('"')) return '"';
	if (!value.includes("'") && !value.includes("\n")) return "'";
	return "`";
};

export const formatEnvPair = (row: EnvPairRow) => {
	const quote = pickQuote(row.value, row.quote);
	const comment = row.comment ? ` ${row.comment}` : "";
	return `${row.key}=${quote}${row.value}${quote}${comment}`;
};

export const serializeEnvRows = (rows: EnvRow[]) =>
	rows
		.map((row) => {
			if (row.kind === "other") return row.raw;
			if (
				row.original &&
				row.original.key === row.key &&
				row.original.value === row.value
			) {
				return row.raw;
			}
			return formatEnvPair(row);
		})
		.join("\n");

export const newPairRow = (key: string, value: string): EnvPairRow => ({
	kind: "pair",
	id: nextId(),
	key,
	value,
	quote: "",
	comment: "",
	raw: "",
	original: null,
});

export const pairRows = (rows: EnvRow[]) =>
	rows.filter(
		(row): row is EnvPairRow => row.kind === "pair" && row.key.length > 0,
	);

export const envToMap = (text: string) => {
	const map = new Map<string, string>();
	for (const row of pairRows(parseEnvRows(text))) map.set(row.key, row.value);
	return map;
};

export const parseDotenvPaste = (text: string) =>
	pairRows(parseEnvRows(text.replace(/\r\n?/g, "\n"))).map(
		({ key, value }) => ({ key, value }),
	);

export const looksLikeDotenv = (text: string) =>
	parseDotenvPaste(text).length > 0 &&
	(text.includes("\n") || /^[\w.-]+\s*=/.test(text.trim()));

export const isMaskedValue = (value: string) => value === MASKED_ENV_VALUE;

export const isReferenceValue = (value: string) => value.startsWith("${{");

export const hasMaskedValues = (text: string | null | undefined) =>
	!!text &&
	pairRows(parseEnvRows(text)).some((row) => isMaskedValue(row.value));

export const isLikelySecretKey = (key: string) => SECRET_NAME.test(key);

export const readSecretMarker = (text: string): Set<string> | null => {
	for (const line of text.split("\n")) {
		const match = SECRET_MARKER.exec(line.trim());
		if (match) {
			return new Set(
				(match[1] as string)
					.split(",")
					.map((key) => key.trim())
					.filter(Boolean),
			);
		}
	}
	return null;
};

export const secretKeysFor = (rows: EnvRow[]) => {
	const marker = readSecretMarker(serializeEnvRows(rows));
	const keys = new Set<string>();
	for (const row of pairRows(rows)) {
		if (marker ? marker.has(row.key) : isLikelySecretKey(row.key)) {
			keys.add(row.key);
		}
	}
	return keys;
};

export const withSecretMarker = (rows: EnvRow[], secretKeys: Set<string>) => {
	const pairs = pairRows(rows);
	const matchesDefault = pairs.every(
		(row) => isLikelySecretKey(row.key) === secretKeys.has(row.key),
	);
	const kept = rows.filter(
		(row) => !(row.kind === "other" && SECRET_MARKER.test(row.raw.trim())),
	);
	if (matchesDefault) return kept;
	const listed = pairs
		.map((row) => row.key)
		.filter(
			(key, index, all) => secretKeys.has(key) && all.indexOf(key) === index,
		);
	return [
		{
			kind: "other" as const,
			id: nextId(),
			raw: `# dokploy:secret=${listed.join(",")}`,
		},
		...kept,
	];
};

export const mergeEnvPairs = (
	rows: EnvRow[],
	incoming: { key: string; value: string }[],
	mode: "overwrite" | "keep",
) => {
	const next = [...rows];
	let added = 0;
	let updated = 0;
	let skipped = 0;
	for (const { key, value } of incoming) {
		const index = next.findIndex(
			(row) => row.kind === "pair" && row.key === key,
		);
		if (index === -1) {
			next.push(newPairRow(key, value));
			added++;
			continue;
		}
		const existing = next[index] as EnvPairRow;
		if (mode === "keep" || existing.value === value) {
			skipped++;
			continue;
		}
		next[index] = { ...existing, value };
		updated++;
	}
	return { rows: next, added, updated, skipped };
};

export type EnvDiffEntry = { key: string; before?: string; after?: string };

export const diffEnv = (before: string, after: string) => {
	const a = envToMap(before);
	const b = envToMap(after);
	const added: EnvDiffEntry[] = [];
	const changed: EnvDiffEntry[] = [];
	const removed: EnvDiffEntry[] = [];
	for (const [key, value] of b) {
		if (!a.has(key)) added.push({ key, after: value });
		else if (a.get(key) !== value && !isMaskedValue(value)) {
			changed.push({ key, before: a.get(key), after: value });
		}
	}
	for (const [key, value] of a) {
		if (!b.has(key)) removed.push({ key, before: value });
	}
	return { added, changed, removed };
};

export const fillMaskedValues = (current: string, revealed: string) => {
	const source = new Map<string, EnvPairRow>();
	for (const row of pairRows(parseEnvRows(revealed))) source.set(row.key, row);
	const rows = parseEnvRows(current).map((row) => {
		if (row.kind !== "pair" || !isMaskedValue(row.value)) return row;
		const match = source.get(row.key);
		return match ? { ...match, id: row.id } : row;
	});
	return serializeEnvRows(rows);
};

export const maskPreview = (value: string) =>
	isReferenceValue(value) ? value : value ? MASKED_ENV_VALUE : "";
