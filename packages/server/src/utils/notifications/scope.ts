import { notifications } from "@dokploy/server/db/schema";
import { and, arrayContains, eq, isNull, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { ruleReaches } from "../../services/abhash/notifications/match";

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
 * project, or with a rule that does. Host and server items pass null: they
 * reach only the channels that are not limited to projects.
 */
export const channelsFor = (
	event: PgColumn,
	organizationId: string,
	projectId: string | null,
): SQL | undefined =>
	and(
		eq(notifications.organizationId, organizationId),
		or(
			and(
				eq(event, true),
				projectId
					? or(
							allProjects(),
							arrayContains(notifications.projectIds, [projectId]),
						)
					: allProjects(),
			),
			ruleReaches(event.name, projectId),
		),
	);

/** For events without a project: the switch is on, or a rule has the event. */
export const channelHasEvent = (event: PgColumn): SQL | undefined =>
	or(eq(event, true), ruleReaches(event.name, undefined));
