import { and, eq, inArray, sql } from "drizzle-orm";
import { quote } from "shell-quote";
import { IS_CLOUD } from "../../../constants";
import { db } from "../../../db";
import {
	abhashBackupPolicy,
	abhashBackupRepository,
	abhashBackupRun,
	destinations,
} from "../../../db/schema";
import { redactRcloneCredentials } from "../../../utils/backups/redact";
import {
	getBackupFilesInclude,
	getBackupFolder,
	getS3Credentials,
	normalizeS3Path,
} from "../../../utils/backups/utils";
import { execAsync } from "../../../utils/process/execAsync";
import {
	getVolumeServiceAppName,
	volumeBackupInclude,
} from "../../../utils/volume-backups/backup";
import { findBackupById } from "../../backup";
import { findVolumeBackupById } from "../../volume-backups";
import { getSetting, setSetting } from "../flags";
import { listBackupJobs } from "./catalog";
import { envPrefix, resticCommand } from "./restic";
import { repoMountOf, repositoryEnv, runWhereDataIs } from "./service";

export const GIB = 1024 ** 3;
const SAMPLE_CAP = 90;

/** Destinations are `s3:<destinationId>` or `restic:<repositoryId>`. */
export type StorageSample = {
	at: string;
	destinations: Record<string, number>;
	jobs: Record<string, number>;
};

export type StorageState = {
	samples: StorageSample[];
	/** Price per GB per month, by destination key. */
	prices: Record<string, number>;
};

const keyFor = (organizationId: string) => `backups.storage.${organizationId}`;

export const estimateMonthlyCost = (bytes: number, pricePerGb: number) => {
	if (!(bytes > 0) || !(pricePerGb > 0)) return 0;
	return Math.round((bytes / GIB) * pricePerGb * 100) / 100;
};

/**
 * Change in size over the last `days`, measured from the oldest sample
 * inside the window. Null until there are two samples to compare.
 */
export const storageGrowth = (
	samples: { at: string; bytes: number | undefined }[],
	days: number,
	now = Date.now(),
) => {
	const points = samples
		.filter((sample): sample is { at: string; bytes: number } =>
			Number.isFinite(sample.bytes),
		)
		.map((sample) => ({ time: Date.parse(sample.at), bytes: sample.bytes }))
		.filter((point) => Number.isFinite(point.time) && point.time <= now)
		.sort((a, b) => a.time - b.time);
	const latest = points.at(-1);
	const since = now - days * 86_400_000;
	const baseline = points.find((point) => point.time >= since);
	if (!latest || !baseline || baseline === latest) return null;
	const spanDays = (latest.time - baseline.time) / 86_400_000;
	const bytes = latest.bytes - baseline.bytes;
	return {
		bytes,
		spanDays: Math.round(spanDays * 10) / 10,
		perMonthBytes: spanDays > 0 ? Math.round((bytes / spanDays) * 30) : 0,
	};
};

/** One sample per UTC day: a second measurement the same day replaces it. */
export const appendSample = (
	samples: StorageSample[],
	sample: StorageSample,
	cap = SAMPLE_CAP,
) => {
	const day = sample.at.slice(0, 10);
	return [...samples.filter((entry) => entry.at.slice(0, 10) !== day), sample]
		.sort((a, b) => a.at.localeCompare(b.at))
		.slice(-cap);
};

export const getStorageState = async (
	organizationId: string,
): Promise<StorageState> => {
	const stored = await getSetting<Partial<StorageState>>(
		keyFor(organizationId),
		{},
	);
	return { samples: stored.samples ?? [], prices: stored.prices ?? {} };
};

export const setStoragePrice = async (
	organizationId: string,
	destinationKey: string,
	pricePerGb: number | null,
	updatedBy?: string,
) => {
	const state = await getStorageState(organizationId);
	if (pricePerGb === null || pricePerGb <= 0) {
		delete state.prices[destinationKey];
	} else {
		state.prices[destinationKey] = pricePerGb;
	}
	await setSetting(keyFor(organizationId), state, updatedBy);
	return state;
};

const rcloneSize = async (flags: string[], path: string, include: string) => {
	try {
		const { stdout } = await execAsync(
			`rclone size --json ${flags.join(" ")} --include ${quote([include])} ${quote([path])}`,
		);
		const parsed = JSON.parse(stdout) as { bytes?: number };
		return Number(parsed.bytes ?? 0);
	} catch (error) {
		const detail = redactRcloneCredentials(String(error));
		if (/directory not found|object not found/i.test(detail)) return 0;
		console.error("[backups] Could not size a destination:", detail);
		return undefined;
	}
};

/**
 * Sizes every job on an S3 destination with rclone and every restic
 * repository with `restic stats`, then records the result as today's sample.
 * A job that cannot be sized is left out rather than counted as empty.
 */
export const measureStorage = async (organizationId: string) => {
	const jobs = await listBackupJobs(organizationId);
	const sample: StorageSample = {
		at: new Date().toISOString(),
		destinations: {},
		jobs: {},
	};
	const add = (key: string, bytes: number) => {
		sample.destinations[key] = (sample.destinations[key] ?? 0) + bytes;
	};

	if (!IS_CLOUD) {
		for (const job of jobs) {
			try {
				if (job.run.engine === "dump") {
					const backup = await findBackupById(job.run.backupId);
					// findBackupById leaves the credentials out.
					const destination = await db.query.destinations.findFirst({
						where: eq(destinations.destinationId, backup.destinationId),
					});
					if (!destination) continue;
					const bytes = await rcloneSize(
						getS3Credentials(destination),
						`:s3:${destination.bucket}/${getBackupFolder(backup)}`,
						getBackupFilesInclude(backup),
					);
					if (bytes === undefined) continue;
					sample.jobs[job.id] = bytes;
					add(`s3:${destination.destinationId}`, bytes);
				} else if (job.run.engine === "volume") {
					const volume = await findVolumeBackupById(job.run.volumeBackupId);
					const destination = await db.query.destinations.findFirst({
						where: eq(destinations.destinationId, volume.destinationId),
					});
					if (!destination) continue;
					const bytes = await rcloneSize(
						getS3Credentials(destination),
						`:s3:${destination.bucket}/${normalizeS3Path(volume.prefix || "")}${getVolumeServiceAppName(volume)}/`,
						volumeBackupInclude(volume.volumeName),
					);
					if (bytes === undefined) continue;
					sample.jobs[job.id] = bytes;
					add(`s3:${destination.destinationId}`, bytes);
				}
			} catch (error) {
				console.error(
					"[backups] Could not size a backup job:",
					redactRcloneCredentials(String(error)),
				);
			}
		}
	}

	const repositories = await db.query.abhashBackupRepository.findMany({
		where: eq(abhashBackupRepository.organizationId, organizationId),
	});
	for (const repository of repositories) {
		if (!repository.initialized) continue;
		try {
			// A local repository only exists on the server its policies run on.
			const policy = await db.query.abhashBackupPolicy.findFirst({
				where: eq(abhashBackupPolicy.repositoryId, repository.id),
				columns: { serverId: true },
			});
			const env = await repositoryEnv(repository);
			const result = await runWhereDataIs(
				policy?.serverId ?? null,
				`${envPrefix(env)} ${resticCommand(
					["stats", "--mode raw-data", "--json"],
					{ env, repoMount: repoMountOf(repository) },
				)}`,
				{ timeoutMs: 10 * 60_000 },
			);
			if (result.exitCode !== 0) continue;
			const line = result.stdout
				.split("\n")
				.reverse()
				.find((entry) => entry.trim().startsWith("{"));
			const stats = JSON.parse(line ?? "{}") as { total_size?: number };
			if (Number.isFinite(Number(stats.total_size))) {
				add(`restic:${repository.id}`, Number(stats.total_size));
			}
		} catch (error) {
			console.error("[backups] Could not size a restic repository:", error);
		}
	}

	const state = await getStorageState(organizationId);
	state.samples = appendSample(state.samples, sample);
	await setSetting(keyFor(organizationId), state);
	return sample;
};

export type StorageDestination = {
	key: string;
	name: string;
	kind: "s3" | "restic";
	bytes: number | null;
	pricePerGb: number | null;
	monthlyCost: number | null;
	growth30d: ReturnType<typeof storageGrowth>;
	history: { at: string; bytes: number }[];
};

export type StorageJob = {
	id: string;
	name: string;
	project: string | null;
	destinationKey: string | null;
	/** Measured size on S3, or for restic the data its runs added. */
	bytes: number | null;
	deduplicated: boolean;
};

/** What the Storage tab shows, from recorded samples only: no remote calls. */
export const getStorageOverview = async (organizationId: string) => {
	const state = await getStorageState(organizationId);
	const latest = state.samples.at(-1) ?? null;
	const [s3, repositories, jobs] = await Promise.all([
		db
			.select({ id: destinations.destinationId, name: destinations.name })
			.from(destinations)
			.where(eq(destinations.organizationId, organizationId)),
		db
			.select({
				id: abhashBackupRepository.id,
				name: abhashBackupRepository.name,
			})
			.from(abhashBackupRepository)
			.where(eq(abhashBackupRepository.organizationId, organizationId)),
		listBackupJobs(organizationId),
	]);

	const policyIds = jobs
		.filter((job) => job.run.engine === "restic")
		.map((job) => job.id);
	const added = policyIds.length
		? await db
				.select({
					policyId: abhashBackupRun.policyId,
					bytes: sql<number>`coalesce(sum(${abhashBackupRun.bytesAdded}), 0)::bigint`,
				})
				.from(abhashBackupRun)
				.where(
					and(
						inArray(abhashBackupRun.policyId, policyIds),
						eq(abhashBackupRun.status, "succeeded"),
					),
				)
				.groupBy(abhashBackupRun.policyId)
		: [];
	const addedBy = new Map(
		added.map((row) => [row.policyId, Number(row.bytes)]),
	);
	const policies = policyIds.length
		? await db
				.select({
					id: abhashBackupPolicy.id,
					repositoryId: abhashBackupPolicy.repositoryId,
				})
				.from(abhashBackupPolicy)
				.where(inArray(abhashBackupPolicy.id, policyIds))
		: [];
	const repositoryOf = new Map(
		policies.map((row) => [row.id, row.repositoryId]),
	);

	const destinationRows: StorageDestination[] = [
		...s3.map((row) => ({
			key: `s3:${row.id}`,
			name: row.name,
			kind: "s3" as const,
		})),
		...repositories.map((row) => ({
			key: `restic:${row.id}`,
			name: row.name,
			kind: "restic" as const,
		})),
	].map((row) => {
		const bytes = latest?.destinations[row.key];
		const pricePerGb = state.prices[row.key] ?? null;
		return {
			...row,
			bytes: bytes ?? null,
			pricePerGb,
			monthlyCost:
				bytes !== undefined && pricePerGb !== null
					? estimateMonthlyCost(bytes, pricePerGb)
					: null,
			growth30d: storageGrowth(
				state.samples.map((sample) => ({
					at: sample.at,
					bytes: sample.destinations[row.key],
				})),
				30,
			),
			history: state.samples
				.filter((sample) => sample.destinations[row.key] !== undefined)
				.map((sample) => ({
					at: sample.at,
					bytes: sample.destinations[row.key] as number,
				})),
		};
	});

	const s3Of = new Map<string, string>();
	{
		const dumpIds = jobs
			.filter((job) => job.run.engine === "dump")
			.map((job) => job.id);
		const volumeIds = jobs
			.filter((job) => job.run.engine === "volume")
			.map((job) => job.id);
		const [dumpRows, volumeRows] = await Promise.all([
			dumpIds.length
				? db.query.backups.findMany({
						where: (fields, { inArray: within }) =>
							within(fields.backupId, dumpIds),
						columns: { backupId: true, destinationId: true },
					})
				: [],
			volumeIds.length
				? db.query.volumeBackups.findMany({
						where: (fields, { inArray: within }) =>
							within(fields.volumeBackupId, volumeIds),
						columns: { volumeBackupId: true, destinationId: true },
					})
				: [],
		]);
		for (const row of dumpRows) s3Of.set(row.backupId, row.destinationId);
		for (const row of volumeRows)
			s3Of.set(row.volumeBackupId, row.destinationId);
	}

	const jobRows: StorageJob[] = jobs.map((job) => {
		if (job.run.engine === "restic") {
			const repositoryId = repositoryOf.get(job.id);
			return {
				id: job.id,
				name: job.name,
				project: job.project,
				destinationKey: repositoryId ? `restic:${repositoryId}` : null,
				bytes: addedBy.get(job.id) ?? null,
				deduplicated: true,
			};
		}
		const destinationId = s3Of.get(job.id);
		return {
			id: job.id,
			name: job.name,
			project: job.project,
			destinationKey: destinationId ? `s3:${destinationId}` : null,
			bytes: latest?.jobs[job.id] ?? null,
			deduplicated: false,
		};
	});

	const priced = destinationRows.filter((row) => row.monthlyCost !== null);
	return {
		measuredAt: latest?.at ?? null,
		totalBytes: destinationRows.reduce((sum, row) => sum + (row.bytes ?? 0), 0),
		monthlyCost: priced.length
			? Math.round(
					priced.reduce((sum, row) => sum + (row.monthlyCost ?? 0), 0) * 100,
				) / 100
			: null,
		destinations: destinationRows,
		jobs: jobRows,
	};
};
