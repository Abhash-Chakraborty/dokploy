import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import { IS_CLOUD, paths } from "../../../constants";
import { db } from "../../../db";
import {
	abhashBackupPolicy,
	abhashBackupRun,
	abhashDrillPolicy,
	abhashDrillRun,
	applications,
	backups,
	certificates,
	compose,
	deployments,
	libsql,
	mariadb,
	mongo,
	mysql,
	notifications,
	postgres,
	redis,
	server,
} from "../../../db/schema";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { listBackupJobs } from "../backups/catalog";
import { listOrphanVolumes, measureDisk } from "../cleanup/runs";
import { sendFactsNotification } from "../notify";
import {
	acmeCertificates,
	backupStale,
	type ExpiringCert,
	expiringSoon,
	forecastDisk,
	longStopped,
	parseServiceInventory,
	SERVICE_INVENTORY_SCRIPT,
	topGrowers,
} from "./logic";
import { coverage, recoveryDrills } from "./recovery";
import { listRightsizing } from "./rightsizing";
import { diskSamples, measureContainerLogs, upkeepTargets } from "./samples";

const run = (serverId: string | null, command: string) =>
	serverId ? execAsyncRemote(serverId, command) : execAsync(command);

const SERVICE_TABLES = [
	applications,
	compose,
	postgres,
	mysql,
	mariadb,
	mongo,
	redis,
	libsql,
] as const;

const appNamesOn = async (serverId: string | null) => {
	const names = new Set<string>();
	for (const table of SERVICE_TABLES) {
		for (const row of await db
			.select({ appName: table.appName, serverId: table.serverId })
			.from(table)) {
			if ((row.serverId ?? null) === serverId) names.add(row.appName);
		}
	}
	return names;
};

const certificatesOn = async (
	organizationId: string,
	serverId: string | null,
	now: number,
): Promise<ExpiringCert[]> => {
	const { DYNAMIC_TRAEFIK_PATH } = paths(!!serverId);
	const acme = await run(
		serverId,
		`cat ${join(DYNAMIC_TRAEFIK_PATH, "acme.json")} 2>/dev/null || true`,
	)
		.then((result) => acmeCertificates(result.stdout))
		.catch(() => [] as string[]);
	const custom = await db.query.certificates.findMany({
		where: eq(certificates.organizationId, organizationId),
		columns: { certificateData: true, serverId: true },
	});
	return expiringSoon(
		[
			...acme.map((pem) => ({ pem, source: "acme" as const })),
			...custom
				.filter((row) => (row.serverId ?? null) === serverId)
				.map((row) => ({
					pem: row.certificateData,
					source: "custom" as const,
				})),
		],
		now,
	);
};

const serverName = async (serverId: string | null) => {
	if (!serverId) return "Dokploy host";
	const row = await db.query.server.findFirst({
		where: eq(server.serverId, serverId),
		columns: { name: true },
	});
	return row?.name ?? serverId;
};

export const serverReport = async (
	organizationId: string,
	serverId: string | null,
) => {
	const now = Date.now();
	const [name, disk, samples, logs, inventory, known, certs, orphans] =
		await Promise.all([
			serverName(serverId),
			measureDisk(serverId).catch(() => null),
			diskSamples(organizationId, serverId, 14),
			measureContainerLogs(serverId).catch(() => null),
			run(serverId, SERVICE_INVENTORY_SCRIPT)
				.then((result) => parseServiceInventory(result.stdout))
				.catch(() => null),
			appNamesOn(serverId),
			certificatesOn(organizationId, serverId, now),
			listOrphanVolumes(serverId).catch(() => null),
		]);
	const totalBytes =
		disk?.totalBytes ?? samples[samples.length - 1]?.totalBytes ?? 0;
	const forecast = forecastDisk(
		samples.map((sample) => ({
			at: sample.createdAt.getTime(),
			usedBytes: sample.usedBytes,
		})),
		totalBytes,
	);
	const weekAgo = now - 7 * 86_400_000;
	const weekSamples = samples.filter(
		(sample) => sample.createdAt.getTime() >= weekAgo,
	);
	const first = weekSamples[0];
	const last = weekSamples[weekSamples.length - 1];
	const growers =
		first && last && first !== last
			? topGrowers(first.breakdown, last.breakdown)
			: [];
	const stopped = inventory
		? longStopped(inventory, now)
				.filter((row) => known.has(row.name))
				.map((row) => ({
					name: row.name,
					since: new Date(row.updatedAt).toISOString(),
				}))
		: [];
	const unlimited =
		inventory && logs && !logs.daemonLimited
			? inventory.filter((row) => !row.logDriver).length
			: 0;
	return {
		serverId,
		name,
		reachable: !!disk,
		disk,
		trend: samples.map((sample) => ({
			at: sample.createdAt.toISOString(),
			percent: sample.totalBytes
				? Math.round((sample.usedBytes / sample.totalBytes) * 1000) / 10
				: 0,
		})),
		forecast,
		growers,
		logs: logs
			? { bytes: logs.bytes, daemonLimited: logs.daemonLimited, unlimited }
			: null,
		certs,
		stopped,
		orphanVolumes: orphans ?? [],
	};
};

export type ServerReport = Awaited<ReturnType<typeof serverReport>>;

const latestSuccesses = async (organizationId: string) => {
	const jobs = await listBackupJobs(organizationId);
	const dumpIds = jobs
		.filter((job) => job.kind === "dump")
		.map((job) => job.id);
	const resticIds = jobs
		.filter((job) => job.kind === "restic")
		.map((job) => job.id);
	const [dumpRows, dumpDone, resticRows, resticDone] = await Promise.all([
		dumpIds.length
			? db.query.backups.findMany({
					where: inArray(backups.backupId, dumpIds),
					columns: {
						backupId: true,
						postgresId: true,
						mysqlId: true,
						mariadbId: true,
						mongoId: true,
						libsqlId: true,
					},
				})
			: [],
		dumpIds.length
			? db
					.selectDistinctOn([deployments.backupId], {
						owner: deployments.backupId,
						at: deployments.createdAt,
					})
					.from(deployments)
					.where(
						and(
							inArray(deployments.backupId, dumpIds),
							eq(deployments.status, "done"),
						),
					)
					.orderBy(deployments.backupId, desc(deployments.createdAt))
			: [],
		resticIds.length
			? db.query.abhashBackupPolicy.findMany({
					where: inArray(abhashBackupPolicy.id, resticIds),
					columns: { id: true, target: true },
				})
			: [],
		resticIds.length
			? db
					.selectDistinctOn([abhashBackupRun.policyId], {
						owner: abhashBackupRun.policyId,
						at: abhashBackupRun.startedAt,
					})
					.from(abhashBackupRun)
					.where(
						and(
							inArray(abhashBackupRun.policyId, resticIds),
							eq(abhashBackupRun.status, "succeeded"),
						),
					)
					.orderBy(abhashBackupRun.policyId, desc(abhashBackupRun.startedAt))
			: [],
	]);
	const doneAt = new Map<string, Date>();
	for (const row of [...dumpDone, ...resticDone]) {
		if (row.owner) doneAt.set(row.owner, new Date(row.at));
	}
	const best = new Map<string, Date>();
	const note = (databaseId: string, at: Date | undefined) => {
		if (!at) return;
		const prev = best.get(databaseId);
		if (!prev || prev < at) best.set(databaseId, at);
	};
	for (const row of dumpRows) {
		const id =
			row.postgresId ||
			row.mysqlId ||
			row.mariadbId ||
			row.mongoId ||
			row.libsqlId;
		if (id) note(id, doneAt.get(row.backupId));
	}
	for (const row of resticRows) note(row.target, doneAt.get(row.id));
	return { jobs, best };
};

/** Databases with no good backup in 48 hours, covered or not. */
export const staleBackups = async (organizationId: string) => {
	const { jobs, best } = await latestSuccesses(organizationId);
	const databases = await coverage(organizationId, jobs);
	const now = Date.now();
	return databases
		.map((database) => ({
			...database,
			lastSuccessAt: best.get(database.id)?.toISOString() ?? null,
		}))
		.filter((database) => backupStale(database.lastSuccessAt, now));
};

const failedDrills = async (organizationId: string) => {
	const policies = await db
		.select({
			id: abhashDrillPolicy.id,
			name: abhashBackupPolicy.name,
		})
		.from(abhashDrillPolicy)
		.innerJoin(
			abhashBackupPolicy,
			eq(abhashBackupPolicy.id, abhashDrillPolicy.policyId),
		)
		.where(eq(abhashDrillPolicy.organizationId, organizationId));
	const latest = policies.length
		? await db
				.selectDistinctOn([abhashDrillRun.drillPolicyId])
				.from(abhashDrillRun)
				.where(
					inArray(
						abhashDrillRun.drillPolicyId,
						policies.map((policy) => policy.id),
					),
				)
				.orderBy(abhashDrillRun.drillPolicyId, desc(abhashDrillRun.startedAt))
		: [];
	const out = latest
		.filter((row) => row.status === "failed")
		.map((row) => ({
			name:
				policies.find((policy) => policy.id === row.drillPolicyId)?.name ??
				"Backup",
			at: row.startedAt.toISOString(),
			error: row.error,
		}));
	const recovery = (await recoveryDrills(organizationId, 1))[0];
	if (recovery?.status === "failed") {
		out.unshift({
			name: "Dokploy itself",
			at: recovery.startedAt.toISOString(),
			error: recovery.error,
		});
	}
	return out;
};

const currentVersion = async () => {
	try {
		const raw = await readFile(join(process.cwd(), "package.json"), "utf8");
		return (JSON.parse(raw) as { version?: string }).version ?? null;
	} catch {
		return null;
	}
};

const pendingUpdate = async () => {
	if (IS_CLOUD) return null;
	const version = await currentVersion();
	if (!version) return null;
	const { getUpdateData } = await import("../../settings");
	const data = await getUpdateData(version).catch(() => null);
	return data?.updateAvailable
		? { current: version, latest: data.latestVersion }
		: null;
};

const cache = new Map<string, { at: number; value: UpkeepReport }>();
const CACHE_MS = 5 * 60_000;

export const upkeepReport = async (
	organizationId: string,
	options: { fresh?: boolean; serverIds?: Set<string> | null } = {},
) => {
	const hit = cache.get(organizationId);
	const filter = (report: UpkeepReport) =>
		options.serverIds
			? {
					...report,
					servers: report.servers.filter(
						(row) =>
							row.serverId === null || options.serverIds?.has(row.serverId),
					),
				}
			: report;
	if (!options.fresh && hit && Date.now() - hit.at < CACHE_MS) {
		return filter(hit.value);
	}
	const targets = await upkeepTargets(organizationId);
	const [servers, stale, drills, update, rightsizing] = await Promise.all([
		Promise.all(
			targets.map((target) => serverReport(organizationId, target.serverId)),
		),
		staleBackups(organizationId).catch(() => []),
		failedDrills(organizationId).catch(() => []),
		pendingUpdate().catch(() => null),
		listRightsizing(organizationId).catch(() => []),
	]);
	const value = {
		generatedAt: new Date().toISOString(),
		servers,
		staleBackups: stale,
		failedDrills: drills,
		update,
		rightsizing: rightsizing.length,
	};
	cache.set(organizationId, { at: Date.now(), value });
	return filter(value);
};

export type UpkeepReport = {
	generatedAt: string;
	servers: ServerReport[];
	staleBackups: Awaited<ReturnType<typeof staleBackups>>;
	failedDrills: Awaited<ReturnType<typeof failedDrills>>;
	update: Awaited<ReturnType<typeof pendingUpdate>>;
	rightsizing: number;
};

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/** One line per server and one per org-wide finding, for the weekly digest. */
export const digestFacts = (report: UpkeepReport) => {
	const facts: { name: string; value: string }[] = [];
	for (const row of report.servers) {
		if (!row.disk) {
			facts.push({ name: row.name, value: "Did not answer" });
			continue;
		}
		const parts = [`disk ${row.disk.percent}%`];
		if (row.forecast.daysToFull !== null) {
			parts.push(`full in about ${row.forecast.daysToFull} days`);
		}
		if (row.growers[0]) {
			parts.push(`${row.growers[0].category} grew ${gb(row.growers[0].bytes)}`);
		}
		if (row.certs.length)
			parts.push(`${row.certs.length} certificates expiring`);
		if (row.stopped.length)
			parts.push(`${row.stopped.length} stopped 30+ days`);
		if (row.orphanVolumes.length) {
			parts.push(`${row.orphanVolumes.length} leftover volumes`);
		}
		if (row.logs?.unlimited) {
			parts.push(`${row.logs.unlimited} services without log limits`);
		}
		facts.push({ name: row.name, value: parts.join(", ") });
	}
	facts.push({
		name: "Backups",
		value: report.staleBackups.length
			? `${report.staleBackups.length} databases with no good backup in 48 hours: ${report.staleBackups
					.slice(0, 5)
					.map((row) => row.name)
					.join(", ")}`
			: "Every database has a backup from the last 48 hours",
	});
	if (report.failedDrills.length) {
		facts.push({
			name: "Restore drills",
			value: `${report.failedDrills.length} failed: ${report.failedDrills.map((row) => row.name).join(", ")}`,
		});
	}
	if (report.update) {
		facts.push({
			name: "Dokploy",
			value: `${report.update.latest} is out, this server runs ${report.update.current}`,
		});
	}
	if (report.rightsizing) {
		facts.push({
			name: "Right-sizing",
			value: `${report.rightsizing} services could use a different memory size`,
		});
	}
	return facts;
};

/** The weekly digest, to channels that get server threshold alerts. */
export const sendUpkeepDigest = async (organizationId: string) => {
	const channels = await db.query.notifications.findMany({
		where: and(
			eq(notifications.organizationId, organizationId),
			eq(notifications.serverThreshold, true),
		),
		columns: { notificationId: true },
	});
	if (channels.length === 0) return 0;
	const report = await upkeepReport(organizationId, { fresh: true });
	return sendFactsNotification(organizationId, {
		title: "Weekly server upkeep",
		type: "upkeep-digest",
		notificationIds: channels.map((channel) => channel.notificationId),
		facts: digestFacts(report),
	});
};
