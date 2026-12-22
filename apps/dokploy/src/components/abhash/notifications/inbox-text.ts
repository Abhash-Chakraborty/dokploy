type Source = {
	title: string;
	facts: { name: string; value: string }[];
};

/**
 * Splits "CI failed: org/repo · job" into what happened and where, and joins
 * the facts the title does not already say into one line.
 */
export const inboxText = ({ title, facts }: Source) => {
	const split = title.indexOf(": ");
	const hasKind = split > 0 && split <= 40;
	const said = title.toLowerCase();
	return {
		kind: hasKind ? title.slice(0, split) : null,
		subject: hasKind ? title.slice(split + 2) : title,
		details: facts
			.filter((f) => f.value.trim() && !said.includes(f.value.toLowerCase()))
			.slice(0, 3)
			.map((f) => `${f.name}: ${f.value}`)
			.join(" · "),
	};
};

export const shortAge = (date: Date, now = Date.now()) => {
	const minutes = Math.floor((now - date.getTime()) / 60_000);
	if (minutes < 1) return "now";
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.floor(hours / 24)}d`;
};
