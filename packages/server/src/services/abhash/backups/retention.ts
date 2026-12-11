import { quote } from "shell-quote";
import { z } from "zod";
import { getSetting, setSetting } from "../flags";

const KEY = "backups.retention";

const count = z.number().int().min(0).max(1000);

export const gfsTiersSchema = z.object({
	last: count.default(0),
	daily: count.default(0),
	weekly: count.default(0),
	monthly: count.default(0),
});

export type GfsTiers = z.infer<typeof gfsTiersSchema>;

export type DatedFile = { name: string; time: Date };

const dayKey = (time: Date) => time.toISOString().slice(0, 10);

const monthKey = (time: Date) => time.toISOString().slice(0, 7);

/** ISO 8601 week, in UTC: weeks start on Monday and week 1 holds a Thursday. */
export const isoWeekKey = (time: Date) => {
	const date = new Date(
		Date.UTC(time.getUTCFullYear(), time.getUTCMonth(), time.getUTCDate()),
	);
	const weekday = date.getUTCDay() || 7;
	date.setUTCDate(date.getUTCDate() + 4 - weekday);
	const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
	const week = Math.ceil(((date.getTime() - yearStart) / 86_400_000 + 1) / 7);
	return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
};

export const hasTiers = (
	tiers: GfsTiers | null | undefined,
): tiers is GfsTiers =>
	!!tiers && tiers.last + tiers.daily + tiers.weekly + tiers.monthly > 0;

/**
 * Grandfather-father-son selection, the same rules restic's forget uses: the
 * newest backup of each of the N most recent days that have one, of each of
 * the M most recent ISO weeks, and of each of the K most recent months, plus
 * the `last` newest. A backup kept by any rule is kept. Empty tiers keep
 * everything, so a mistake here can never delete a whole destination.
 */
export const selectGfsKeep = (
	files: DatedFile[],
	tiers: GfsTiers,
): Set<string> => {
	const sorted = [...files]
		.filter((file) => !Number.isNaN(file.time.getTime()))
		.sort((a, b) => b.time.getTime() - a.time.getTime());
	if (!hasTiers(tiers)) return new Set(files.map((file) => file.name));

	const kept = new Set<string>();
	for (const file of sorted.slice(0, tiers.last)) kept.add(file.name);

	const bucket = (limit: number, key: (time: Date) => string) => {
		if (limit <= 0) return;
		const seen = new Set<string>();
		for (const file of sorted) {
			const value = key(file.time);
			if (seen.has(value)) continue;
			if (seen.size >= limit) break;
			seen.add(value);
			kept.add(file.name);
		}
	};
	bucket(tiers.daily, dayKey);
	bucket(tiers.weekly, isoWeekKey);
	bucket(tiers.monthly, monthKey);
	return kept;
};

/**
 * `rclone lsf --format tp` prints "2026-12-01 03:00:00;name". rclone runs in
 * a UTC container, so the time is read as UTC.
 */
export const parseRcloneTimed = (stdout: string): DatedFile[] =>
	stdout
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => {
			const separator = line.indexOf(";");
			const stamp = line.slice(0, separator).trim();
			const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(stamp)
				? `${stamp.slice(0, 19).replace(" ", "T")}Z`
				: stamp;
			return { name: line.slice(separator + 1), time: new Date(iso) };
		});

export const getRetentionMap = async () => {
	const stored = await getSetting<Record<string, unknown>>(KEY, {}).catch(
		() => ({}),
	);
	const result: Record<string, GfsTiers> = {};
	for (const [jobId, value] of Object.entries(stored ?? {})) {
		const parsed = gfsTiersSchema.safeParse(value);
		if (parsed.success) result[jobId] = parsed.data;
	}
	return result;
};

/** Null when the job has no tiers and keeps its own "keep latest" count. */
export const getJobRetention = async (
	jobId: string,
): Promise<GfsTiers | null> => {
	const tiers = (await getRetentionMap())[jobId];
	return hasTiers(tiers) ? tiers : null;
};

export const setJobRetention = async (
	jobId: string,
	tiers: GfsTiers | null,
	updatedBy?: string,
) => {
	const map = await getRetentionMap();
	if (hasTiers(tiers)) map[jobId] = gfsTiersSchema.parse(tiers);
	else delete map[jobId];
	await setSetting(KEY, map, updatedBy);
};

/**
 * Lists one job's files on an S3 destination and deletes the ones the tiers
 * do not keep. `run` runs where the job uploads from.
 */
export const pruneS3WithGfs = async ({
	run,
	rcloneFlags,
	path,
	include,
	tiers,
}: {
	run: (command: string) => Promise<{ stdout: string }>;
	rcloneFlags: string[];
	path: string;
	include: string;
	tiers: GfsTiers;
}) => {
	const { stdout } = await run(
		`rclone lsf ${rcloneFlags.join(" ")} --files-only --include ${quote([include])} --format "tp" --use-server-modtime ${quote([path])}`,
	);
	const files = parseRcloneTimed(stdout);
	const kept = selectGfsKeep(files, tiers);
	const removed: string[] = [];
	for (const file of files) {
		if (kept.has(file.name)) continue;
		await run(
			`rclone deletefile ${rcloneFlags.join(" ")} ${quote([`${path}${file.name}`])}`,
		);
		removed.push(file.name);
	}
	return { kept: [...kept], removed };
};
