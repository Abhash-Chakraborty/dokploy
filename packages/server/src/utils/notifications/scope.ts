import { notifications } from "@dokploy/server/db/schema";
import { and, arrayContains, eq, isNull, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

export const coversProject = (
	projectIds: string[] | null | undefined,
	projectId: string | null,
) =>
	!projectIds?.length || (projectId !== null && projectIds.includes(projectId));

const allProjects = () =>
	or(
		isNull(notifications.projectIds),
		sql`cardinality(${notifications.projectIds}) = 0`,
	);

/**
 * Channels in the organization with the event turned on that cover the
 * project. Host and server items pass null: they reach only the channels
 * that are not limited to projects.
 */
export const channelsFor = (
	event: PgColumn,
	organizationId: string,
	projectId: string | null,
): SQL | undefined =>
	and(
		eq(event, true),
		eq(notifications.organizationId, organizationId),
		projectId
			? or(allProjects(), arrayContains(notifications.projectIds, [projectId]))
			: allProjects(),
	);
