/**
 * Just enough cron to ask "when should this schedule last have run?". Backup
 * schedules are plain 5-field expressions (or 6 with seconds, which are
 * ignored), read in UTC like node-schedule does in the Dokploy container.
 */
const MACROS: Record<string, string> = {
	"@yearly": "0 0 1 1 *",
	"@annually": "0 0 1 1 *",
	"@monthly": "0 0 1 * *",
	"@weekly": "0 0 * * 0",
	"@daily": "0 0 * * *",
	"@midnight": "0 0 * * *",
	"@hourly": "0 * * * *",
};

const NAMES: Record<string, number> = {
	jan: 1,
	feb: 2,
	mar: 3,
	apr: 4,
	may: 5,
	jun: 6,
	jul: 7,
	aug: 8,
	sep: 9,
	oct: 10,
	nov: 11,
	dec: 12,
	sun: 0,
	mon: 1,
	tue: 2,
	wed: 3,
	thu: 4,
	fri: 5,
	sat: 6,
};

const value = (text: string) => {
	const named = NAMES[text.toLowerCase()];
	if (named !== undefined) return named;
	if (!/^\d+$/.test(text)) throw new Error(`Not a cron value: ${text}`);
	return Number(text);
};

const parseField = (field: string, min: number, max: number) => {
	const allowed = new Set<number>();
	for (const part of field.split(",")) {
		const [range = "", stepText] = part.split("/");
		const step = stepText ? Number(stepText) : 1;
		if (!Number.isInteger(step) || step < 1) {
			throw new Error(`Bad cron step: ${part}`);
		}
		let from = min;
		let to = max;
		if (range !== "*" && range !== "?") {
			const [start = "", end] = range.split("-");
			from = value(start);
			to = end === undefined ? (stepText ? max : from) : value(end);
		}
		if (from < min || to > max || from > to) {
			throw new Error(`Cron value out of range: ${part}`);
		}
		for (let n = from; n <= to; n += step) allowed.add(n);
	}
	return allowed;
};

export type CronSchedule = {
	minutes: Set<number>;
	hours: Set<number>;
	days: Set<number>;
	months: Set<number>;
	weekdays: Set<number>;
	dayRestricted: boolean;
	weekdayRestricted: boolean;
};

export const parseCron = (expression: string): CronSchedule => {
	const text = MACROS[expression.trim().toLowerCase()] ?? expression.trim();
	let fields = text.split(/\s+/);
	if (fields.length === 6) fields = fields.slice(1);
	if (fields.length !== 5) throw new Error(`Not a cron expression: ${text}`);
	const [minute = "", hour = "", day = "", month = "", weekday = ""] = fields;
	const weekdays = parseField(weekday, 0, 7);
	if (weekdays.has(7)) weekdays.add(0);
	return {
		minutes: parseField(minute, 0, 59),
		hours: parseField(hour, 0, 23),
		days: parseField(day, 1, 31),
		months: parseField(month, 1, 12),
		weekdays,
		dayRestricted: day !== "*" && day !== "?",
		weekdayRestricted: weekday !== "*" && weekday !== "?",
	};
};

const matches = (cron: CronSchedule, time: Date) => {
	if (!cron.minutes.has(time.getUTCMinutes())) return false;
	if (!cron.hours.has(time.getUTCHours())) return false;
	if (!cron.months.has(time.getUTCMonth() + 1)) return false;
	const day = cron.days.has(time.getUTCDate());
	const weekday = cron.weekdays.has(time.getUTCDay());
	// Classic cron: when both are restricted, either one matching is enough.
	if (cron.dayRestricted && cron.weekdayRestricted) return day || weekday;
	return day && weekday;
};

const MINUTE = 60_000;

/** The most recent run times at or before `now`, newest first. */
export const previousRuns = (
	expression: string,
	now: Date,
	count = 2,
	lookbackDays = 62,
): Date[] => {
	const cron = parseCron(expression);
	const runs: Date[] = [];
	let time = Math.floor(now.getTime() / MINUTE) * MINUTE;
	const stop = time - lookbackDays * 24 * 60 * MINUTE;
	while (time >= stop && runs.length < count) {
		const date = new Date(time);
		if (matches(cron, date)) runs.push(date);
		time -= MINUTE;
	}
	return runs;
};

/**
 * The oldest a newest backup may be and still be on schedule. A run that
 * started within `grace` may still be uploading, so the one before it counts.
 * Null when the schedule doesn't run often enough to judge.
 */
export const backupDeadline = (
	expression: string,
	now: Date,
	grace = 6 * 60 * MINUTE,
	slack = 60 * MINUTE,
) => {
	const [latest, before] = previousRuns(expression, now, 2);
	if (!latest) return null;
	const due = now.getTime() - latest.getTime() < grace ? before : latest;
	if (!due) return null;
	return new Date(due.getTime() - slack);
};
