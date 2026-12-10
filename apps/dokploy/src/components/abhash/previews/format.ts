import { format, formatDistanceToNow } from "date-fns";
import type { RouterOutputs } from "~/utils/api";

export type PreviewRow = RouterOutputs["previews"]["forService"][number];
export type PreviewDevice = "desktop" | "mobile";
export type PreviewFile =
	| "desktop.webp"
	| "desktop-thumb.webp"
	| "mobile.webp"
	| "mobile-thumb.webp";
export type PreviewSource = "domain" | "container" | "host-port";

export const previewSrc = (row: PreviewRow, file: PreviewFile) =>
	`/api/previews/${row.deploymentId}/${file}?v=${encodeURIComponent(
		String(row.capturedAt ? new Date(row.capturedAt).getTime() : ""),
	)}`;

// Rows written before the source column existed have none.
export const sourceOf = (row: PreviewRow): PreviewSource | null =>
	(row as PreviewRow & { source?: PreviewSource | null }).source ?? null;

export const isInternal = (row: PreviewRow) => {
	const source = sourceOf(row);
	return source === "container" || source === "host-port";
};

export const formatPercent = (value: number) =>
	`${value < 10 ? Number(value.toFixed(1)) : Math.round(value)}%`;

const NO_CHANGE_BELOW = 0.1;

export const diffSentence = (diff: number | null | undefined) => {
	if (diff == null) return "First preview";
	if (diff < NO_CHANGE_BELOW) return "No visible change";
	return `${formatPercent(diff)} changed since the previous deploy`;
};

export const diffSummary = (row: PreviewRow) => {
	const { desktopDiff: desktop, mobileDiff: mobile } = row;
	if (desktop == null || mobile == null) return diffSentence(desktop ?? mobile);
	const part = (diff: number) =>
		diff < NO_CHANGE_BELOW ? "none" : formatPercent(diff);
	if (part(desktop) === part(mobile)) return diffSentence(desktop);
	return `${part(desktop)} changed on desktop, ${part(mobile)} on phone, since the previous deploy`;
};

export const diffPair = (row: PreviewRow) => {
	const { desktopDiff: desktop, mobileDiff: mobile } = row;
	if (desktop == null && mobile == null) return "First preview";
	const part = (diff: number | null) =>
		diff == null
			? "new"
			: diff < NO_CHANGE_BELOW
				? "none"
				: formatPercent(diff);
	if (part(desktop) === "none" && part(mobile) === "none") {
		return "No visible change";
	}
	return `${part(desktop)} on desktop · ${part(mobile)} on phone`;
};

export const takenAgo = (row: PreviewRow) => {
	const when = row.capturedAt ?? row.createdAt;
	return formatDistanceToNow(new Date(when), { addSuffix: true });
};

export const takenOn = (row: PreviewRow) =>
	format(new Date(row.capturedAt ?? row.createdAt), "MMM d, HH:mm");

export const takenOnAmong = (row: PreviewRow, rows: PreviewRow[]) => {
	const label = takenOn(row);
	const clash = rows.some(
		(other) =>
			other.deploymentId !== row.deploymentId && takenOn(other) === label,
	);
	return clash
		? format(new Date(row.capturedAt ?? row.createdAt), "MMM d, HH:mm:ss")
		: label;
};

export const hostOf = (url: string | null) => {
	if (!url) return "";
	// Container previews store a label like "web:80", which URL would read as a scheme.
	if (!url.includes("://")) return url;
	try {
		const parsed = new URL(url);
		return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
	} catch {
		return url;
	}
};

export const previewName = (row: PreviewRow) =>
	row.title || hostOf(row.url) || "the site";
