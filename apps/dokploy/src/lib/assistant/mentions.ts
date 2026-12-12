export const MENTION_KINDS = [
	"project",
	"server",
	"application",
	"compose",
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
	"libsql",
] as const;
export type MentionKind = (typeof MENTION_KINDS)[number];

export interface Mention {
	kind: MentionKind;
	id: string;
	label: string;
}

const MENTION =
	/@\[([^\]\n]{1,120})\]\((project|server|application|compose|postgres|mysql|mariadb|mongo|redis|libsql):([A-Za-z0-9_-]{1,64})\)/g;

/** How a picked mention sits in the message text. */
export const mentionToken = (mention: Mention) =>
	`@[${mention.label.replace(/[[\]\n]/g, " ").trim()}](${mention.kind}:${mention.id})`;

export const MAX_MENTIONS = 8;

/** The distinct mentions in a message, in order, at most eight. */
export const parseMentions = (text: string): Mention[] => {
	const seen = new Set<string>();
	const found: Mention[] = [];
	for (const match of text.matchAll(MENTION)) {
		const [, label, kind, id] = match;
		if (!label || !kind || !id) continue;
		const key = `${kind}:${id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		found.push({ kind: kind as MentionKind, id, label });
		if (found.length === MAX_MENTIONS) break;
	}
	return found;
};

/** Message text with mentions shown as their names. */
export const plainMentions = (text: string) =>
	text.replace(MENTION, (_, label: string) => `@${label}`);

export const splitMentions = (text: string) => {
	const pieces: ({ text: string } | { mention: Mention })[] = [];
	let last = 0;
	for (const match of text.matchAll(MENTION)) {
		const [whole, label, kind, id] = match;
		const start = match.index ?? 0;
		if (start > last) pieces.push({ text: text.slice(last, start) });
		pieces.push({
			mention: { kind: kind as MentionKind, id: id ?? "", label: label ?? "" },
		});
		last = start + whole.length;
	}
	if (last < text.length) pieces.push({ text: text.slice(last) });
	return pieces;
};
