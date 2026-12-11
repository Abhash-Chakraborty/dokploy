import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { abhashSecret, projects } from "../../../db/schema";
import { getOrganizationVariables } from "./layers";

export type ReferenceHolder =
	| "application"
	| "compose"
	| "postgres"
	| "mysql"
	| "mariadb"
	| "mongo"
	| "redis"
	| "libsql"
	| "environment"
	| "project"
	| "organization";

export type SecretReference = {
	type: ReferenceHolder;
	id: string;
	name: string;
	projectId?: string;
	projectName?: string;
	environmentId?: string;
	environmentName?: string;
	/** Dashboard path of the service, when the holder is one. */
	path?: string;
};

type SecretScopeRow = Pick<
	typeof abhashSecret.$inferSelect,
	"id" | "name" | "scopeType" | "scopeId"
>;

const NAME_IN_TEXT = /\$\{\{secret\.([A-Za-z0-9_]+)\}\}/g;

export const secretNamesIn = (...texts: (string | null | undefined)[]) => {
	const names = new Set<string>();
	for (const text of texts) {
		if (!text) continue;
		for (const match of text.matchAll(NAME_IN_TEXT)) {
			names.add(match[1] as string);
		}
	}
	return names;
};

/**
 * The secret a reference resolves to at deploy time: the closest scope wins,
 * environment, then project, then organization. Mirrors resolveSecretRefs.
 */
export const attributeReference = (
	secrets: SecretScopeRow[],
	name: string,
	at: { projectId?: string; environmentId?: string },
) => {
	const named = secrets.filter((s) => s.name === name);
	return (
		named.find(
			(s) =>
				s.scopeType === "environment" &&
				!!at.environmentId &&
				s.scopeId === at.environmentId,
		) ??
		named.find(
			(s) =>
				s.scopeType === "project" &&
				!!at.projectId &&
				s.scopeId === at.projectId,
		) ??
		named.find((s) => s.scopeType === "organization")
	);
};

const SERVICE_KINDS = [
	["applications", "application", "applicationId"],
	["compose", "compose", "composeId"],
	["postgres", "postgres", "postgresId"],
	["mysql", "mysql", "mysqlId"],
	["mariadb", "mariadb", "mariadbId"],
	["mongo", "mongo", "mongoId"],
	["redis", "redis", "redisId"],
	["libsql", "libsql", "libsqlId"],
] as const;

type EnvRow = {
	name: string;
	env?: string | null;
	buildArgs?: string | null;
	buildSecrets?: string | null;
} & Record<string, unknown>;

/**
 * Where each secret is referenced right now, by reading every env the
 * organization holds. Env columns are encrypted at rest, so this cannot be
 * a LIKE query.
 */
export const findSecretReferences = async (
	organizationId: string,
): Promise<Map<string, SecretReference[]>> => {
	const secrets = await db.query.abhashSecret.findMany({
		where: eq(abhashSecret.organizationId, organizationId),
		columns: { id: true, name: true, scopeType: true, scopeId: true },
	});
	const bySecret = new Map<string, SecretReference[]>();
	if (secrets.length === 0) return bySecret;

	const add = (
		texts: (string | null | undefined)[],
		at: { projectId?: string; environmentId?: string },
		reference: SecretReference,
	) => {
		for (const name of secretNamesIn(...texts)) {
			const secret = attributeReference(secrets, name, at);
			if (!secret) continue;
			const list = bySecret.get(secret.id) ?? [];
			list.push(reference);
			bySecret.set(secret.id, list);
		}
	};

	add(
		[await getOrganizationVariables(organizationId)],
		{},
		{
			type: "organization",
			id: organizationId,
			name: "Organization variables",
		},
	);

	const rows = await db.query.projects.findMany({
		where: eq(projects.organizationId, organizationId),
		columns: { projectId: true, name: true, env: true },
		with: {
			environments: {
				columns: { environmentId: true, name: true, env: true },
				// Only the columns read below. Loading whole rows packs every column
				// into one json_build_array, and applications has more than the 100
				// arguments Postgres allows, so the whole query would fail.
				with: {
					applications: {
						columns: {
							applicationId: true,
							name: true,
							env: true,
							buildArgs: true,
							buildSecrets: true,
						},
					},
					compose: { columns: { composeId: true, name: true, env: true } },
					postgres: { columns: { postgresId: true, name: true, env: true } },
					mysql: { columns: { mysqlId: true, name: true, env: true } },
					mariadb: { columns: { mariadbId: true, name: true, env: true } },
					mongo: { columns: { mongoId: true, name: true, env: true } },
					redis: { columns: { redisId: true, name: true, env: true } },
					libsql: { columns: { libsqlId: true, name: true, env: true } },
				},
			},
		},
	});

	for (const project of rows) {
		add(
			[project.env],
			{ projectId: project.projectId },
			{
				type: "project",
				id: project.projectId,
				name: `${project.name} shared variables`,
				projectId: project.projectId,
				projectName: project.name,
			},
		);
		for (const environment of project.environments) {
			const at = {
				projectId: project.projectId,
				environmentId: environment.environmentId,
			};
			const where = {
				projectId: project.projectId,
				projectName: project.name,
				environmentId: environment.environmentId,
				environmentName: environment.name,
			};
			add([environment.env], at, {
				type: "environment",
				id: environment.environmentId,
				name: `${environment.name} shared variables`,
				...where,
			});
			for (const [relation, type, idColumn] of SERVICE_KINDS) {
				const services = (environment as Record<string, unknown>)[relation] as
					| EnvRow[]
					| undefined;
				for (const service of services ?? []) {
					const id = service[idColumn] as string;
					add([service.env, service.buildArgs, service.buildSecrets], at, {
						type,
						id,
						name: service.name,
						...where,
						path: `/dashboard/project/${project.projectId}/environment/${environment.environmentId}/services/${type}/${id}`,
					});
				}
			}
		}
	}
	return bySecret;
};

/** Never resolved in this long, and referenced nowhere, counts as unused. */
export const UNUSED_AFTER_DAYS = 30;

export const isUnusedSecret = (
	secret: { lastUsedAt: Date | null; createdAt: Date },
	referenceCount: number,
	now = new Date(),
) => {
	if (referenceCount > 0) return false;
	const since = secret.lastUsedAt ?? secret.createdAt;
	return now.getTime() - since.getTime() > UNUSED_AFTER_DAYS * 86_400_000;
};
