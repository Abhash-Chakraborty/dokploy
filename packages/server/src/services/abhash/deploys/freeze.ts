import type { FreezeWindow } from "../../../db/schema";

const MINUTES_PER_WEEK = 7 * 24 * 60;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const parseTime = (value: string) => {
	const match = /^(\d{1,2}):(\d{2})$/.exec(value);
	if (!match) return null;
	const hours = Number(match[1]);
	const minutes = Number(match[2]);
	if (hours > 23 || minutes > 59) return null;
	return hours * 60 + minutes;
};

/** Minute of the week (0 = Sunday 00:00) at `now` on the wall clock of `timeZone`. */
export const minuteOfWeek = (now: Date, timeZone: string) => {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		weekday: "short",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(now);
	const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
	const day = DAYS.indexOf(get("weekday"));
	return day * 1440 + Number(get("hour")) * 60 + Number(get("minute"));
};

export const isValidTimeZone = (timeZone: string) => {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone });
		return true;
	} catch {
		return false;
	}
};

/** Problems with a window as typed, or null when it can be saved. */
export const freezeWindowProblem = (window: FreezeWindow): string | null => {
	if (window.kind === "once") {
		const start = Date.parse(window.startsAt);
		const end = Date.parse(window.endsAt);
		if (Number.isNaN(start) || Number.isNaN(end)) return "Pick a start and end";
		if (end <= start) return "The end must come after the start";
		return null;
	}
	if (!isValidTimeZone(window.timeZone)) return "Unknown time zone";
	const start = parseTime(window.startTime);
	const end = parseTime(window.endTime);
	if (start === null || end === null) return "Times look like 18:00";
	if (window.startDay === window.endDay && start === end) {
		return "The window starts and ends at the same moment";
	}
	return null;
};

/** When the window ends if it covers `now`, otherwise null. */
export const freezeEndsAt = (window: FreezeWindow, now: Date): Date | null => {
	if (freezeWindowProblem(window)) return null;
	if (window.kind === "once") {
		const start = Date.parse(window.startsAt);
		const end = Date.parse(window.endsAt);
		return now.getTime() >= start && now.getTime() < end ? new Date(end) : null;
	}
	const start =
		window.startDay * 1440 + (parseTime(window.startTime) as number);
	const end = window.endDay * 1440 + (parseTime(window.endTime) as number);
	const current = minuteOfWeek(now, window.timeZone);
	// A window like Friday 18:00 to Monday 09:00 wraps past Saturday night.
	const inside =
		start < end
			? current >= start && current < end
			: current >= start || current < end;
	if (!inside) return null;
	const remaining = (end - current + MINUTES_PER_WEEK) % MINUTES_PER_WEEK;
	const at = new Date(now.getTime() + remaining * 60_000);
	at.setSeconds(0, 0);
	return at;
};

export type ActiveFreeze = { window: FreezeWindow; endsAt: Date };

/** The freeze covering `now` that lasts longest, or null. */
export const activeFreeze = (
	windows: FreezeWindow[],
	now: Date = new Date(),
): ActiveFreeze | null => {
	let found: ActiveFreeze | null = null;
	for (const window of windows) {
		const endsAt = freezeEndsAt(window, now);
		if (endsAt && (!found || endsAt > found.endsAt)) {
			found = { window, endsAt };
		}
	}
	return found;
};

export const describeWindow = (window: FreezeWindow) =>
	window.kind === "once"
		? `${window.startsAt} to ${window.endsAt}`
		: `${DAYS[window.startDay]} ${window.startTime} to ${DAYS[window.endDay]} ${window.endTime} (${window.timeZone})`;

/** "Mon 8 Dec, 09:00 Europe/Berlin", in the window's own time zone. */
export const formatFreezeEnd = (freeze: ActiveFreeze) => {
	const timeZone =
		freeze.window.kind === "weekly" && isValidTimeZone(freeze.window.timeZone)
			? freeze.window.timeZone
			: "UTC";
	const text = new Intl.DateTimeFormat("en-GB", {
		timeZone,
		weekday: "short",
		day: "numeric",
		month: "short",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(freeze.endsAt);
	return `${text} ${timeZone}`;
};
