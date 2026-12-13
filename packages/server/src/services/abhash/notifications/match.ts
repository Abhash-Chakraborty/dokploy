import { type SQL, sql } from "drizzle-orm";
import type { AbhashNotificationRule } from "../../../db/schema/abhash-notification-rules";
import { notifications } from "../../../db/schema/notification";
import { legacyForkEvents } from "./catalog";

/**
 * True for a channel that has an enabled rule with the event and the project.
 * Columns of the rule table are written by name: drizzle's relational queries
 * re-alias every column object in a where clause to the outer table.
 * `projectId` undefined skips the project check (server and org events);
 * null reaches only rules for every project, as the channel row does.
 */
export const ruleReaches = (
	eventKey: string,
	projectId: string | null | undefined,
): SQL => {
	const projects =
		projectId === undefined
			? sql`true`
			: projectId === null
				? sql`(r.project_ids is null or cardinality(r.project_ids) = 0)`
				: sql`(r.project_ids is null or cardinality(r.project_ids) = 0 or ${projectId} = any(r.project_ids))`;
	return sql`exists (select 1 from abhash_notification_rule r where r.notification_id = ${notifications.notificationId} and r.enabled and ${eventKey} = any(r.events) and ${projects})`;
};

type RuleLike = Pick<
	AbhashNotificationRule,
	"events" | "projectIds" | "enabled"
>;

const overlaps = (
	limit: string[] | null | undefined,
	projectIds: string[] | undefined,
) =>
	projectIds === undefined ||
	!limit?.length ||
	limit.some((id) => projectIds.includes(id));

/**
 * Whether a fork event reaches a channel: through the channel's own picks
 * (or what it got before picks existed) or through one of its rules.
 * `projectIds` are the projects the event is about; undefined means none.
 */
export const channelHearsEvent = (
	channel: Record<string, unknown> & { projectIds: string[] | null },
	picked: string[] | null,
	rules: RuleLike[],
	eventKey: string,
	projectIds?: string[],
): boolean => {
	const own = picked ?? legacyForkEvents(channel);
	if (own.includes(eventKey) && overlaps(channel.projectIds, projectIds)) {
		return true;
	}
	return rules.some(
		(rule) =>
			rule.enabled &&
			rule.events.includes(eventKey) &&
			overlaps(rule.projectIds, projectIds),
	);
};
