import { format, formatDistanceToNow } from "date-fns";
import type { RouterOutputs } from "~/utils/api";

export type PreviewRow = RouterOutputs["previews"]["forService"][number];
export type PreviewDevice = "desktop" | "mobile";
export type PreviewFile =
	| "desktop.webp"
	| "desktop-thumb.webp"
	| "mobile.webp"
	| "mobile-thumb.webp";

export const previewSrc = (row: PreviewRow, file: PreviewFile) =>
	`/api/previews/${row.deploymentId}/${file}?v=${encodeURIComponent(
		String(row.capturedAt ? new Date(row.capturedAt).getTime() : ""),
	)}`;

export const formatPercent = (value: number) =>
	`${value < 10 ? Number(value.toFixed(1)) : Math.round(value)}%`;

const NO_CHANGE_BELOW = 0.1;

export const diffSentence = (diff: number | null | undefined) => {
	if (diff == null) return "First capture";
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

export const diffShort = (diff: number | null | undefined) => {
	if (diff == null) return "First capture";
	if (diff < NO_CHANGE_BELOW) return "No change";
	return `${formatPercent(diff)} changed`;
};

export const capturedAgo = (row: PreviewRow) => {
	const when = row.capturedAt ?? row.createdAt;
	return formatDistanceToNow(new Date(when), { addSuffix: true });
};

export const capturedOn = (row: PreviewRow) =>
	format(new Date(row.capturedAt ?? row.createdAt), "MMM d, HH:mm");

export const capturedOnAmong = (row: PreviewRow, rows: PreviewRow[]) => {
	const label = capturedOn(row);
	const clash = rows.some(
		(other) =>
			other.deploymentId !== row.deploymentId && capturedOn(other) === label,
	);
	return clash
		? format(new Date(row.capturedAt ?? row.createdAt), "MMM d, HH:mm:ss")
		: label;
};

export const hostOf = (url: string | null) => {
	if (!url) return "";
	try {
		const parsed = new URL(url);
		return `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
	} catch {
		return url;
	}
};
