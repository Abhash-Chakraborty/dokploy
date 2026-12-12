/**
 * Just enough of HuJSON (JSON with comments and trailing commas) to read a
 * policy file and change parts of it in place, so the comments and layout
 * the owner wrote survive Dokploy's edits.
 */

export type Span = { start: number; end: number };

const skipString = (text: string, index: number) => {
	for (let i = index + 1; i < text.length; i++) {
		if (text[i] === "\\") i++;
		else if (text[i] === '"') return i + 1;
	}
	throw new HujsonError("A string is not closed", index);
};

const skipComment = (text: string, index: number) => {
	if (text[index + 1] === "/") {
		const end = text.indexOf("\n", index);
		return end === -1 ? text.length : end;
	}
	const end = text.indexOf("*/", index + 2);
	if (end === -1) throw new HujsonError("A comment is not closed", index);
	return end + 2;
};

export class HujsonError extends Error {
	constructor(
		message: string,
		public readonly index: number,
	) {
		super(message);
		this.name = "HujsonError";
	}
}

/** Skips whitespace and comments from `index`. */
const skipBlank = (text: string, index: number) => {
	let i = index;
	while (i < text.length) {
		const char = text[i];
		if (char === " " || char === "\t" || char === "\n" || char === "\r") i++;
		else if (char === "/" && (text[i + 1] === "/" || text[i + 1] === "*"))
			i = skipComment(text, i);
		else break;
	}
	return i;
};

/** The end of the value that starts at `index` (after blanks). */
const skipValue = (text: string, index: number): number => {
	const i = skipBlank(text, index);
	const char = text[i];
	if (char === '"') return skipString(text, i);
	if (char === "{" || char === "[") {
		const close = char === "{" ? "}" : "]";
		let j = i + 1;
		for (;;) {
			j = skipBlank(text, j);
			if (j >= text.length) throw new HujsonError(`Missing ${close}`, i);
			if (text[j] === close) return j + 1;
			if (text[j] === ",") {
				j++;
				continue;
			}
			if (char === "{") {
				j = skipString(text, skipBlank(text, j));
				j = skipBlank(text, j);
				if (text[j] !== ":") throw new HujsonError("Expected :", j);
				j++;
			}
			j = skipValue(text, j);
		}
	}
	const match = /^[-+0-9.eEa-z]+/.exec(text.slice(i));
	if (!match) throw new HujsonError(`Unexpected ${char ?? "end"}`, i);
	return i + match[0].length;
};

/** Plain JSON text: comments become spaces and trailing commas go. */
export const standardize = (text: string) => {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const char = text[i] as string;
		if (char === '"') {
			const end = skipString(text, i);
			out += text.slice(i, end);
			i = end;
		} else if (char === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
			const end = skipComment(text, i);
			out += text.slice(i, end).replace(/[^\n]/g, " ");
			i = end;
		} else if (char === ",") {
			const next = skipBlank(text, i + 1);
			out += text[next] === "}" || text[next] === "]" ? " " : ",";
			i++;
		} else {
			out += char;
			i++;
		}
	}
	return out;
};

export const lineAt = (text: string, index: number) =>
	text.slice(0, index).split("\n").length;

/** Parses HuJSON; errors carry the line they were found on. */
export const parseHujson = <T = unknown>(text: string): T => {
	const plain = standardize(text);
	try {
		return JSON.parse(plain) as T;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		try {
			skipValue(text, 0);
		} catch (found) {
			if (found instanceof HujsonError) {
				throw new Error(`Line ${lineAt(text, found.index)}: ${found.message}`);
			}
		}
		throw new Error(message.replace(/, ".*$/s, ""));
	}
};

type Member = { key: string; keySpan: Span; value: Span; entry: Span };

/** The members of the object whose `{` is at `open`. */
export const objectMembers = (text: string, open: number): Member[] => {
	const members: Member[] = [];
	let j = open + 1;
	for (;;) {
		j = skipBlank(text, j);
		if (j >= text.length || text[j] === "}") return members;
		if (text[j] === ",") {
			j++;
			continue;
		}
		const keyStart = j;
		const keyEnd = skipString(text, j);
		const key = JSON.parse(text.slice(keyStart, keyEnd)) as string;
		j = skipBlank(text, keyEnd) + 1;
		const valueStart = skipBlank(text, j);
		const valueEnd = skipValue(text, valueStart);
		members.push({
			key,
			keySpan: { start: keyStart, end: keyEnd },
			value: { start: valueStart, end: valueEnd },
			entry: { start: keyStart, end: valueEnd },
		});
		j = valueEnd;
	}
};

/** The elements of the array whose `[` is at `open`. */
export const arrayElements = (text: string, open: number): Span[] => {
	const elements: Span[] = [];
	let j = open + 1;
	for (;;) {
		j = skipBlank(text, j);
		if (j >= text.length || text[j] === "]") return elements;
		if (text[j] === ",") {
			j++;
			continue;
		}
		const end = skipValue(text, j);
		elements.push({ start: j, end });
		j = end;
	}
};

/** The span of the document's root object. */
export const rootObject = (text: string): Span => {
	const start = skipBlank(text, 0);
	if (text[start] !== "{")
		throw new HujsonError("The policy must be an object", start);
	return { start, end: skipValue(text, start) };
};

export const topLevel = (text: string, key: string) =>
	objectMembers(text, rootObject(text).start).find(
		(member) => member.key === key,
	);

const indentOf = (text: string, index: number) => {
	const lineStart = text.lastIndexOf("\n", index - 1) + 1;
	return /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? "";
};

const indentJson = (value: unknown, indent: string) =>
	JSON.stringify(value, null, "\t").replace(/\n/g, `\n${indent}`);

/** Index of the closing bracket of a container value. */
const closeOf = (span: Span) => span.end - 1;

/**
 * Adds a value at the end of an array or object container, after the last
 * entry, keeping a trailing comma style if the file uses one.
 */
const appendTo = (
	text: string,
	container: Span,
	entries: Span[],
	render: (indent: string) => string,
) => {
	const close = closeOf(container);
	if (entries.length === 0) {
		const outer = indentOf(text, container.start);
		const inner = `${outer}\t`;
		const body = text.slice(container.start + 1, close);
		const kept = body.trim() ? `${body.replace(/\s+$/, "")}` : "";
		return `${text.slice(0, container.start + 1)}${kept}\n${inner}${render(inner)},\n${outer}${text.slice(close)}`;
	}
	const last = entries[entries.length - 1] as Span;
	const indent = indentOf(text, last.start);
	const after = skipBlank(text, last.end);
	const hasComma = text[after] === ",";
	const insertAt = hasComma ? after + 1 : last.end;
	return `${text.slice(0, insertAt)}${hasComma ? "" : ","}\n${indent}${render(indent)}${hasComma ? "," : ""}${text.slice(insertAt)}`;
};

/** Removes an entry and the comma that belongs to it. */
const removeSpan = (text: string, span: Span) => {
	let end = span.end;
	const after = skipBlank(text, end);
	if (text[after] === ",") end = after + 1;
	let start = span.start;
	const lineStart = text.lastIndexOf("\n", start - 1) + 1;
	if (!text.slice(lineStart, start).trim()) start = lineStart;
	const nextLine = text.indexOf("\n", end);
	if (nextLine !== -1 && !text.slice(end, nextLine).trim()) end = nextLine + 1;
	else if (start === lineStart && start > 0) start--;
	return text.slice(0, start) + text.slice(end);
};

/** Adds a top-level member before the closing brace. */
export const addTopLevel = (text: string, key: string, value: unknown) => {
	const root = rootObject(text);
	const members = objectMembers(text, root.start);
	return appendTo(
		text,
		root,
		members.map((member) => member.entry),
		(indent) => `${JSON.stringify(key)}: ${indentJson(value, indent)}`,
	);
};

/** Adds `key: value` to a top-level object member, creating it if needed. */
export const addToObject = (
	text: string,
	parent: string,
	key: string,
	value: unknown,
) => {
	const member = topLevel(text, parent);
	if (!member) return addTopLevel(text, parent, { [key]: value });
	const entries = objectMembers(text, member.value.start);
	return appendTo(
		text,
		member.value,
		entries.map((entry) => entry.entry),
		(indent) => `${JSON.stringify(key)}: ${indentJson(value, indent)}`,
	);
};

/** Appends to a top-level array member, creating it if needed. */
export const addToArray = (text: string, parent: string, value: unknown) => {
	const member = topLevel(text, parent);
	if (!member) return addTopLevel(text, parent, [value]);
	return appendTo(
		text,
		member.value,
		arrayElements(text, member.value.start),
		(indent) => indentJson(value, indent),
	);
};

/** Removes the elements of a top-level array that match. */
export const removeFromArray = (
	text: string,
	parent: string,
	match: (value: unknown) => boolean,
) => {
	const member = topLevel(text, parent);
	if (!member) return text;
	const doomed = arrayElements(text, member.value.start).filter((span) =>
		match(parseHujson(text.slice(span.start, span.end))),
	);
	let out = text;
	for (const span of doomed.reverse()) out = removeSpan(out, span);
	return out;
};

/** Line ranges of the elements of a top-level array, for linking rows to lines. */
export const elementLines = (text: string, parent: string) => {
	const member = topLevel(text, parent);
	if (!member || text[member.value.start] !== "[") return [];
	return arrayElements(text, member.value.start).map((span) => ({
		from: lineAt(text, span.start),
		to: lineAt(text, span.end),
		value: parseHujson(text.slice(span.start, span.end)),
	}));
};

/** Line ranges of the members of a top-level object. */
export const memberLines = (text: string, parent: string) => {
	const member = topLevel(text, parent);
	if (!member || text[member.value.start] !== "{") return [];
	return objectMembers(text, member.value.start).map((entry) => ({
		key: entry.key,
		from: lineAt(text, entry.entry.start),
		to: lineAt(text, entry.entry.end),
	}));
};
