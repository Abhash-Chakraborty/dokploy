export type PatchLanguage = "js" | "python" | "go" | "yaml" | "dotenv";

export const languageOf = (path: string): PatchLanguage | null => {
	const base = path.split("/").pop()?.toLowerCase() ?? "";
	if (/^\.env(\..+)?$/.test(base) && !/\.(example|sample|template)$/.test(base))
		return "dotenv";
	if (/\.(m?[jt]sx?|cjs|cts|mts)$/.test(base)) return "js";
	if (base.endsWith(".py")) return "python";
	if (base.endsWith(".go")) return "go";
	if (/\.ya?ml$/.test(base)) return "yaml";
	return null;
};

export type FilePatch = {
	path: string;
	before: string;
	after: string;
	language: PatchLanguage;
	note: string | null;
};

const QUOTES = ['"', "'", "`"];

/** The quoted string literal around [start, end) on a line, if any. */
const enclosingString = (line: string, start: number, end: number) => {
	for (let open = start - 1; open >= 0; open--) {
		const q = line[open] as string;
		if (!QUOTES.includes(q) || line[open - 1] === "\\") continue;
		const close = line.indexOf(q, end);
		if (close < 0) return null;
		return { open, close, quote: q };
	}
	return null;
};

const jsReplace = (line: string, start: number, end: number, name: string) => {
	const ref = `process.env.${name}`;
	const str = enclosingString(line, start, end);
	if (!str) return `${line.slice(0, start)}${ref}${line.slice(end)}`;
	const lead = line.slice(str.open + 1, start);
	const tail = line.slice(end, str.close);
	if (!lead && !tail)
		return `${line.slice(0, str.open)}${ref}${line.slice(str.close + 1)}`;
	const escaped = (s: string) =>
		str.quote === "`" ? s : s.replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
	return `${line.slice(0, str.open)}\`${escaped(lead)}\${${ref}}${escaped(tail)}\`${line.slice(str.close + 1)}`;
};

const pyReplace = (line: string, start: number, end: number, name: string) => {
	const ref = `os.environ["${name}"]`;
	const str = enclosingString(line, start, end);
	if (!str) return `${line.slice(0, start)}${ref}${line.slice(end)}`;
	const lead = line.slice(str.open + 1, start);
	const tail = line.slice(end, str.close);
	if (!lead && !tail)
		return `${line.slice(0, str.open)}${ref}${line.slice(str.close + 1)}`;
	const prefix = line.slice(0, str.open);
	const isF = /f$/i.test(prefix);
	const braces = (s: string) =>
		isF ? s : s.replace(/\{/g, "{{").replace(/\}/g, "}}");
	const q = str.quote === '"' ? "'" : '"';
	const fref = `os.environ[${q}${name}${q}]`;
	return `${isF ? prefix : `${prefix}f`}${str.quote}${braces(lead)}{${fref}}${braces(tail)}${str.quote}${line.slice(str.close + 1)}`;
};

const goReplace = (line: string, start: number, end: number, name: string) => {
	const ref = `os.Getenv("${name}")`;
	const str = enclosingString(line, start, end);
	if (!str) return `${line.slice(0, start)}${ref}${line.slice(end)}`;
	const lead = line.slice(str.open + 1, start);
	const tail = line.slice(end, str.close);
	const q = str.quote;
	const parts = [
		lead ? `${q}${lead}${q}` : null,
		ref,
		tail ? `${q}${tail}${q}` : null,
	].filter(Boolean);
	return `${line.slice(0, str.open)}${parts.join(" + ")}${line.slice(str.close + 1)}`;
};

const ensurePythonOs = (text: string) => {
	if (/^\s*import\s+(?:[\w.]+\s*,\s*)*os\b/m.test(text)) return text;
	const lines = text.split("\n");
	let at = 0;
	while (at < lines.length && /^(#!|#.*coding[:=])/.test(lines[at] ?? "")) at++;
	let lastFuture = -1;
	lines.forEach((l, i) => {
		if (/^from\s+__future__\s+import/.test(l)) lastFuture = i;
	});
	const firstImport = lines.findIndex((l) => /^(import|from)\s+\w/.test(l));
	if (lastFuture >= 0) at = lastFuture + 1;
	else if (firstImport >= 0) at = firstImport;
	lines.splice(at, 0, "import os");
	return lines.join("\n");
};

const ensureGoOs = (text: string) => {
	if (/^[ \t]*(?:import[ \t]+)?(?:\w+[ \t]+)?"os"[ \t]*$/m.test(text))
		return text;
	const block = /^import[ \t]*\([ \t]*$/m.exec(text);
	if (block) {
		const at = block.index + block[0].length;
		return `${text.slice(0, at)}\n\t"os"${text.slice(at)}`;
	}
	const single = /^import[ \t]+((?:\w+[ \t]+)?"[^"]+")[ \t]*$/m.exec(text);
	if (single) {
		return `${text.slice(0, single.index)}import (\n\t${single[1]}\n\t"os"\n)${text.slice(single.index + single[0].length)}`;
	}
	const pkg = /^package[ \t]+\w+[ \t]*$/m.exec(text);
	if (!pkg) return text;
	const at = pkg.index + pkg[0].length;
	return `${text.slice(0, at)}\n\nimport "os"${text.slice(at)}`;
};

/**
 * Rewrites one file so the secret at `line`/`column` is read from the
 * environment instead. Committed .env files lose the line entirely.
 */
export const patchFile = (input: {
	path: string;
	content: string;
	line: number;
	column: number;
	value: string;
	name: string;
}): FilePatch | null => {
	const language = languageOf(input.path);
	if (!language) return null;
	const lines = input.content.split("\n");
	const index = input.line - 1;
	const line = lines[index];
	if (line === undefined) return null;
	const start = input.column - 1;
	const end = start + input.value.length;
	if (input.content.indexOf(input.value) < 0) return null;
	const singleLine = line.slice(start, end) === input.value;
	let after: string;
	let note: string | null = null;
	if (language === "dotenv") {
		const valueLines = input.value.split("\n").length;
		lines.splice(index, valueLines);
		after = lines.join("\n");
		note = `Add ${input.path} to .gitignore so it isn't committed again.`;
	} else if (!singleLine) {
		const ref =
			language === "yaml"
				? `\${${input.name}}`
				: language === "js"
					? `process.env.${input.name}`
					: language === "python"
						? `os.environ["${input.name}"]`
						: `os.Getenv("${input.name}")`;
		after = input.content.split(input.value).join(ref);
	} else {
		const replace =
			language === "js"
				? jsReplace
				: language === "python"
					? pyReplace
					: language === "go"
						? goReplace
						: (l: string, s: number, e: number, n: string) =>
								`${l.slice(0, s)}\${${n}}${l.slice(e)}`;
		lines[index] = replace(line, start, end, input.name);
		after = lines.join("\n");
	}
	if (language === "python") after = ensurePythonOs(after);
	if (language === "go") {
		after = ensureGoOs(after);
		if (/^\s*const\b/m.test(lines[index] ?? ""))
			note = "Go constants can't call os.Getenv; change that const to a var.";
	}
	if (after === input.content) return null;
	return { path: input.path, before: input.content, after, language, note };
};

const lcsDiff = (a: string[], b: string[]) => {
	const n = a.length;
	const m = b.length;
	const dp: number[][] = Array.from({ length: n + 1 }, () =>
		new Array<number>(m + 1).fill(0),
	);
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			dp[i]![j] =
				a[i] === b[j]
					? (dp[i + 1]![j + 1] ?? 0) + 1
					: Math.max(dp[i + 1]![j] ?? 0, dp[i]![j + 1] ?? 0);
		}
	}
	const ops: { op: " " | "-" | "+"; text: string }[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			ops.push({ op: " ", text: a[i] as string });
			i++;
			j++;
		} else if ((dp[i + 1]![j] ?? 0) >= (dp[i]![j + 1] ?? 0)) {
			ops.push({ op: "-", text: a[i++] as string });
		} else {
			ops.push({ op: "+", text: b[j++] as string });
		}
	}
	while (i < n) ops.push({ op: "-", text: a[i++] as string });
	while (j < m) ops.push({ op: "+", text: b[j++] as string });
	return ops;
};

const MAX_LCS = 1500;

/** A unified diff of one file, in the format `git apply` accepts. */
export const unifiedDiff = (
	path: string,
	before: string,
	after: string,
	context = 3,
) => {
	const a = before.split("\n");
	const b = after.split("\n");
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head++;
	let tail = 0;
	while (
		tail < a.length - head &&
		tail < b.length - head &&
		a[a.length - 1 - tail] === b[b.length - 1 - tail]
	)
		tail++;
	const midA = a.slice(head, a.length - tail);
	const midB = b.slice(head, b.length - tail);
	const middle =
		midA.length <= MAX_LCS && midB.length <= MAX_LCS
			? lcsDiff(midA, midB)
			: [
					...midA.map((text) => ({ op: "-" as const, text })),
					...midB.map((text) => ({ op: "+" as const, text })),
				];
	const ops = [
		...a.slice(0, head).map((text) => ({ op: " " as const, text })),
		...middle,
		...a.slice(a.length - tail).map((text) => ({ op: " " as const, text })),
	];
	const oldAt: number[] = [];
	const newAt: number[] = [];
	let o = 1;
	let n = 1;
	for (const op of ops) {
		oldAt.push(o);
		newAt.push(n);
		if (op.op !== "+") o++;
		if (op.op !== "-") n++;
	}
	const changed = ops.flatMap((op, i) => (op.op === " " ? [] : [i]));
	const groups: [number, number][] = [];
	for (const i of changed) {
		const last = groups[groups.length - 1];
		if (last && i - last[1] <= context * 2) last[1] = i;
		else groups.push([i, i]);
	}
	const hunks: string[] = [];
	for (const [first, last] of groups) {
		const from = Math.max(0, first - context);
		const to = Math.min(ops.length, last + context + 1);
		const body = ops.slice(from, to);
		const oldCount = body.filter((x) => x.op !== "+").length;
		const newCount = body.filter((x) => x.op !== "-").length;
		hunks.push(
			`@@ -${oldCount ? oldAt[from] : (oldAt[from] ?? 1) - 1},${oldCount} +${newCount ? newAt[from] : (newAt[from] ?? 1) - 1},${newCount} @@`,
			...body.map((x) => `${x.op}${x.text}`),
		);
	}
	if (!hunks.length) return "";
	return [`--- a/${path}`, `+++ b/${path}`, ...hunks, ""].join("\n");
};
