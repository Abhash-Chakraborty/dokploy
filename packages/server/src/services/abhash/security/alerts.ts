/**
 * The channels a leak alert goes to: the ones picked in Security settings
 * (or all), narrowed to channels that cover a project the repo deploys to.
 */
export const alertChannels = (
	channels: Array<{ notificationId: string; projectIds: string[] | null }>,
	picked: string[],
	projectIds: string[],
): string[] =>
	channels
		.filter((c) => picked.length === 0 || picked.includes(c.notificationId))
		.filter(
			(c) =>
				!c.projectIds?.length ||
				c.projectIds.some((id) => projectIds.includes(id)),
		)
		.map((c) => c.notificationId);
