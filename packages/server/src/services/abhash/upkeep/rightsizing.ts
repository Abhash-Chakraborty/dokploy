import { eq } from "drizzle-orm";
import { db } from "../../../db";
import {
	applications,
	environments,
	mariadb,
	mongo,
	mysql,
	postgres,
	projects,
	redis,
} from "../../../db/schema";
import { type RightsizeSuggestion, rightsize } from "./logic";
import { usageSamples } from "./samples";

export const RIGHTSIZE_KINDS = [
	"application",
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
] as const;
export type RightsizeKind = (typeof RIGHTSIZE_KINDS)[number];

const TABLES = {
	application: applications,
	postgres,
	mysql,
	mariadb,
	mongo,
	redis,
} as const;

const ID_COLUMN = {
	application: applications.applicationId,
	postgres: postgres.postgresId,
	mysql: mysql.mysqlId,
	mariadb: mariadb.mariadbId,
	mongo: mongo.mongoId,
	redis: redis.redisId,
} as const;

export type RightsizeRow = RightsizeSuggestion & {
	kind: RightsizeKind;
	id: string;
	name: string;
	appName: string;
	serverId: string | null;
	environmentId: string;
	projectId: string;
	samples: number;
};

const bytesOf = (value: string | null) => {
	const parsed = value ? Number.parseInt(value, 10) : Number.NaN;
	return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

// Every service table has these columns under the same names.
const tableOf = (kind: RightsizeKind) => TABLES[kind] as typeof applications;

const servicesOf = async (organizationId: string, kind: RightsizeKind) => {
	const table = tableOf(kind);
	return db
		.select({
			id: ID_COLUMN[kind],
			name: table.name,
			appName: table.appName,
			serverId: table.serverId,
			memoryLimit: table.memoryLimit,
			memoryReservation: table.memoryReservation,
			environmentId: table.environmentId,
			projectId: projects.projectId,
		})
		.from(table)
		.innerJoin(
			environments,
			eq(environments.environmentId, table.environmentId),
		)
		.innerJoin(projects, eq(projects.projectId, environments.projectId))
		.where(eq(projects.organizationId, organizationId));
};

/** Services with a memory size worth changing, from the last week of samples. */
export const listRightsizing = async (
	organizationId: string,
	filter?: { kind: RightsizeKind; id: string },
): Promise<RightsizeRow[]> => {
	const services = (
		await Promise.all(
			(filter ? [filter.kind] : RIGHTSIZE_KINDS).map(async (kind) =>
				(
					await servicesOf(organizationId, kind)
				).map((row) => ({ ...row, kind })),
			),
		)
	)
		.flat()
		.filter((row) => !filter || row.id === filter.id);
	const samples = await usageSamples(
		services.map((row) => row.appName),
		7,
	);
	const byApp = new Map<
		string,
		{ values: number[]; first: number; last: number }
	>();
	for (const sample of samples) {
		const at = sample.createdAt.getTime();
		const entry = byApp.get(sample.appName) ?? {
			values: [],
			first: at,
			last: at,
		};
		entry.values.push(sample.memoryBytes);
		entry.first = Math.min(entry.first, at);
		entry.last = Math.max(entry.last, at);
		byApp.set(sample.appName, entry);
	}
	const out: RightsizeRow[] = [];
	for (const service of services) {
		const entry = byApp.get(service.appName);
		if (!entry) continue;
		const suggestion = rightsize({
			limitBytes: bytesOf(service.memoryLimit),
			reservationBytes: bytesOf(service.memoryReservation),
			samples: entry.values,
			// A sampler that starts a few minutes late still counts as a week.
			spanDays: (entry.last - entry.first) / 86_400_000 + 0.05,
		});
		if (!suggestion) continue;
		out.push({
			...suggestion,
			kind: service.kind,
			id: service.id,
			name: service.name,
			appName: service.appName,
			serverId: service.serverId,
			environmentId: service.environmentId,
			projectId: service.projectId,
			samples: entry.values.length,
		});
	}
	return out.sort(
		(a, b) =>
			(b.currentBytes ?? 0) -
			b.suggestedBytes -
			((a.currentBytes ?? 0) - a.suggestedBytes),
	);
};

/**
 * Sets the reservation to the suggestion and the limit to twice it, so a
 * spike has room. Takes effect on the next deploy.
 */
export const applyRightsizing = async (
	organizationId: string,
	kind: RightsizeKind,
	id: string,
) => {
	const [row] = await listRightsizing(organizationId, { kind, id });
	if (!row) throw new Error("There is no size suggestion for this service");
	const values = {
		memoryReservation: String(row.suggestedBytes),
		memoryLimit: String(row.suggestedBytes * 2),
	};
	await db.update(tableOf(kind)).set(values).where(eq(ID_COLUMN[kind], id));
	return { ...row, applied: values };
};
