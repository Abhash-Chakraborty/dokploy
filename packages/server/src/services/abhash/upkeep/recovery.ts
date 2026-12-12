import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import { quote } from "shell-quote";
import { IS_CLOUD } from "../../../constants";
import { db } from "../../../db";
import {
	abhashRecoveryDrill,
	backups,
	destinations,
	environments,
	libsql,
	mariadb,
	mongo,
	mysql,
	notifications,
	postgres,
	projects,
	type RecoveryCheck,
	redis,
} from "../../../db/schema";
import {
	getBackupFolder,
	getDownloadRemote,
	getRcloneFlags,
	getS3Credentials,
} from "../../../utils/backups/utils";
import { execAsync } from "../../../utils/process/execAsync";
import { findBackupById } from "../../backup";
import { findDestinationById } from "../../destination";
import { listBackupJobs } from "../backups/catalog";
import { sendFactsNotification } from "../notify";

export const DRILL_LABEL = "com.abhash.recovery-drill";

/** Tables every working Dokploy has rows in. */
export const EXPECTED_TABLES = ["organization", "user", "member"] as const;

export type DrillRow = typeof abhashRecoveryDrill.$inferSelect;

const webServerBackups = async (organizationId: string) =>
	db
		.select({
			backupId: backups.backupId,
			destinationId: backups.destinationId,
		})
		.from(backups)
		.innerJoin(
			destinations,
			eq(destinations.destinationId, backups.destinationId),
		)
		.where(
			and(
				eq(backups.databaseType, "web-server"),
				eq(destinations.organizationId, organizationId),
			),
		);

type RcloneFile = { Name: string; ModTime?: string };

const latestFile = async (backupId: string) => {
	const backup = await findBackupById(backupId);
	const destination = await findDestinationById(backup.destinationId);
	const folder = getBackupFolder(backup);
	const { stdout } = await execAsync(
		`rclone lsjson ${getS3Credentials(destination).join(" ")} --files-only --no-mimetype --use-server-modtime --include ${quote(["{*.zip,*.zip.bin}"])} ${quote([`:s3:${destination.bucket}/${folder}`])}`,
		{ maxBuffer: 32 * 1024 * 1024 },
	);
	const files = (JSON.parse(stdout || "[]") as RcloneFile[]).sort(
		(a, b) =>
			(Date.parse(b.ModTime ?? "") || 0) - (Date.parse(a.ModTime ?? "") || 0),
	);
	const file = files[0];
	if (!file) return null;
	return { destination, path: `${folder}${file.Name}`, name: file.Name };
};

/** `name<TAB>rows` for every expected table, from the throwaway copy. */
export const countsSql = EXPECTED_TABLES.map(
	(table) => `select '${table}', count(*) from "${table}"`,
).join(" union all ");

export const parseCounts = (stdout: string) => {
	const out = new Map<string, number>();
	for (const line of stdout.split("\n")) {
		const [name = "", count = ""] = line.trim().split("|");
		if (name && Number.isFinite(Number(count))) out.set(name, Number(count));
	}
	return out;
};

export const drillChecks = (input: {
	tableCount: number;
	counts: Map<string, number>;
}): RecoveryCheck[] => [
	{
		name: "Tables restored",
		ok: input.tableCount >= 20,
		detail: `${input.tableCount} tables in the restored copy`,
	},
	...EXPECTED_TABLES.map((table) => {
		const rows = input.counts.get(table);
		return {
			name: `Rows in ${table}`,
			ok: (rows ?? 0) > 0,
			detail: rows === undefined ? "Table missing" : `${rows} rows`,
		};
	}),
];

const running = new Set<string>();

export const recoveryDrillRunning = (organizationId: string) =>
	running.has(organizationId);

/**
 * Restores the latest Dokploy backup into a throwaway Postgres container,
 * checks it, and removes it. The live database is never read or written: the
 * throwaway one has no network and its own random password.
 */
export const runRecoveryDrill = async (input: {
	organizationId: string;
	trigger: "schedule" | "manual";
}): Promise<DrillRow | null> => {
	if (IS_CLOUD) throw new Error("Dokploy Cloud backs itself up");
	if (running.has(input.organizationId)) {
		throw new Error("A recovery drill is already running");
	}
	const [backup] = await webServerBackups(input.organizationId);
	if (!backup && input.trigger === "schedule") return null;
	running.add(input.organizationId);
	const started = Date.now();
	const [row] = await db
		.insert(abhashRecoveryDrill)
		.values({ organizationId: input.organizationId, trigger: input.trigger })
		.returning();
	const drill = row as DrillRow;
	const name = `dokploy-recovery-drill-${drill.id
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "")
		.slice(0, 12)}`;
	let tempDir: string | null = null;
	let file: string | null = null;
	let backupId: string | null = null;
	const finish = async (values: Partial<DrillRow>) => {
		const [done] = await db
			.update(abhashRecoveryDrill)
			.set({
				...values,
				backupId,
				file,
				durationMs: Date.now() - started,
				finishedAt: new Date(),
			})
			.where(eq(abhashRecoveryDrill.id, drill.id))
			.returning();
		return done as DrillRow;
	};
	try {
		if (!backup) throw new Error("Dokploy's own backup is not set up");
		backupId = backup.backupId;
		const latest = await latestFile(backup.backupId);
		if (!latest) throw new Error("The destination has no Dokploy backup yet");
		file = latest.name;
		tempDir = await mkdtemp(join(tmpdir(), "dokploy-recovery-drill-"));
		const remote = getDownloadRemote(latest.destination, latest.path);
		await execAsync(
			`rclone copyto ${getRcloneFlags(latest.destination, remote).join(" ")} ${quote([remote])} ${quote([`${tempDir}/backup.zip`])}`,
		);
		await execAsync(
			`cd ${quote([tempDir])} && unzip -o backup.zip 'database.sql*' >/dev/null`,
		);
		await execAsync(
			`cd ${quote([tempDir])} && if [ -f database.sql.gz ]; then gunzip -f database.sql.gz; fi; test -s database.sql`,
		);
		const image = await execAsync(
			`docker inspect --format '{{.Config.Image}}' $(docker ps -q --filter name=dokploy-postgres | head -n 1) 2>/dev/null || true`,
		)
			.then((result) => result.stdout.trim().split("@")[0] || "postgres:16")
			.catch(() => "postgres:16");
		const password = randomBytes(18).toString("hex");
		await execAsync(
			`docker run -d --name ${name} --label ${DRILL_LABEL}=1 --network none --memory 1g -e POSTGRES_USER=drill -e POSTGRES_DB=drill -e POSTGRES_PASSWORD=${password} ${quote([image])}`,
		);
		await execAsync(
			`for i in $(seq 1 60); do docker exec ${name} pg_isready -U drill -d drill >/dev/null 2>&1 && exit 0; sleep 1; done; exit 1`,
		);
		await execAsync(
			`docker cp ${quote([`${tempDir}/database.sql`])} ${name}:/tmp/database.sql`,
		);
		// pg_restore exits non-zero on harmless warnings (missing roles); the
		// checks below decide whether the restore worked.
		await execAsync(
			`docker exec ${name} pg_restore -U drill -d drill --no-owner --no-acl /tmp/database.sql >/dev/null 2>&1 || true`,
		);
		const tableCount = Number(
			(
				await execAsync(
					`docker exec ${name} psql -U drill -d drill -tAc ${quote(["select count(*) from information_schema.tables where table_schema = 'public'"])}`,
				)
			).stdout.trim(),
		);
		const counts = parseCounts(
			(
				await execAsync(
					`docker exec ${name} psql -U drill -d drill -tA -F '|' -c ${quote([countsSql])}`,
				).catch(() => ({ stdout: "" }))
			).stdout,
		);
		const checks = drillChecks({ tableCount, counts });
		const passed = checks.every((check) => check.ok);
		return await finish({ status: passed ? "passed" : "failed", checks });
	} catch (error) {
		return await finish({
			status: "failed",
			error: error instanceof Error ? error.message : String(error),
		});
	} finally {
		await execAsync(
			`docker rm -f -v $(docker ps -aq --filter label=${DRILL_LABEL}=1 --filter name=${name}) >/dev/null 2>&1 || true`,
		).catch(() => undefined);
		if (tempDir) await rm(tempDir, { recursive: true, force: true });
		running.delete(input.organizationId);
	}
};

export const notifyDrillFailure = async (
	organizationId: string,
	drill: DrillRow,
) => {
	if (drill.status !== "failed") return 0;
	const channels = await db.query.notifications.findMany({
		where: and(
			eq(notifications.organizationId, organizationId),
			eq(notifications.dokployBackup, true),
		),
		columns: { notificationId: true },
	});
	if (channels.length === 0) return 0;
	const failed = drill.checks.filter((check) => !check.ok);
	return sendFactsNotification(organizationId, {
		title: "Dokploy recovery drill failed",
		type: "recovery-drill-failed",
		notificationIds: channels.map((channel) => channel.notificationId),
		facts: [
			{ name: "Backup", value: drill.file ?? "none found" },
			{
				name: "What failed",
				value:
					drill.error ??
					(failed.map((check) => `${check.name}: ${check.detail}`).join("; ") ||
						"Unknown"),
			},
			{
				name: "What to do",
				value:
					"Run Dokploy's backup by hand, then run the drill again from the Recovery page.",
			},
		],
	});
};

export const recoveryDrills = (organizationId: string, limit = 10) =>
	db.query.abhashRecoveryDrill.findMany({
		where: eq(abhashRecoveryDrill.organizationId, organizationId),
		orderBy: desc(abhashRecoveryDrill.startedAt),
		limit,
	});

/** What is backed up, where, and when it last worked. */
export const recoveryStatus = async (organizationId: string) => {
	const [jobs, drills, dokploy] = await Promise.all([
		listBackupJobs(organizationId),
		recoveryDrills(organizationId),
		webServerBackups(organizationId),
	]);
	const databases = await coverage(organizationId, jobs);
	return {
		jobs,
		drills,
		lastDrill: drills.find((drill) => drill.status !== "running") ?? null,
		dokployBackup: dokploy.length > 0,
		databases,
	};
};

const DB_TABLES = {
	postgres: [postgres, postgres.postgresId],
	mysql: [mysql, mysql.mysqlId],
	mariadb: [mariadb, mariadb.mariadbId],
	mongo: [mongo, mongo.mongoId],
	redis: [redis, redis.redisId],
	libsql: [libsql, libsql.libsqlId],
} as const;

type DbKind = keyof typeof DB_TABLES;

/** Every database and whether any backup job covers it. */
export const coverage = async (
	organizationId: string,
	jobs: Awaited<ReturnType<typeof listBackupJobs>>,
) => {
	const covered = new Set<string>();
	const dumpIds = jobs
		.filter((job) => job.kind === "dump")
		.map((job) => job.id);
	if (dumpIds.length) {
		const rows = await db.query.backups.findMany({
			where: inArray(backups.backupId, dumpIds),
			columns: {
				postgresId: true,
				mysqlId: true,
				mariadbId: true,
				mongoId: true,
				libsqlId: true,
			},
		});
		for (const row of rows) {
			for (const id of Object.values(row)) if (id) covered.add(id);
		}
	}
	for (const job of jobs) if (job.kind === "restic") covered.add(job.target);
	const out: { kind: DbKind; id: string; name: string; covered: boolean }[] =
		[];
	for (const kind of Object.keys(DB_TABLES) as DbKind[]) {
		const [raw, idColumn] = DB_TABLES[kind];
		// Every database table has name and environmentId under the same names.
		const table = raw as typeof postgres;
		const rows = await db
			.select({ id: idColumn, name: table.name })
			.from(table)
			.innerJoin(
				environments,
				eq(environments.environmentId, table.environmentId),
			)
			.innerJoin(projects, eq(projects.projectId, environments.projectId))
			.where(eq(projects.organizationId, organizationId));
		for (const row of rows) {
			out.push({
				kind,
				id: row.id,
				name: row.name,
				covered: covered.has(row.id),
			});
		}
	}
	return out;
};
