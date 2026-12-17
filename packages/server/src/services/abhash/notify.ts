import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db";
import { notifications } from "../../db/schema";
import {
	sendCustomNotification,
	sendDiscordNotification,
	sendEmailNotification,
	sendGotifyNotification,
	sendLarkNotification,
	sendMattermostNotification,
	sendNtfyNotification,
	sendPushoverNotification,
	sendResendNotification,
	sendSlackNotification,
	sendTeamsNotification,
	sendTelegramNotification,
} from "../../utils/notifications/utils";
import { inboxForEvent } from "./inbox";
import type { NotifyEventKey } from "./notifications/catalog";
import { channelHearsEvent, loadChannelChoices } from "./notifications/rules";

export type Fact = { name: string; value: string };

export interface FactsMessage {
	title: string;
	facts: Fact[];
	/** Which catalog event this is; also the kind custom webhooks receive. */
	event: NotifyEventKey | "test";
	/** Restrict to these channels; empty or missing means every channel. */
	notificationIds?: string[];
	/** The projects the event is about, for channels and rules limited to projects. */
	projectIds?: string[];
	/** A test send: goes to `notificationIds` whatever they have picked. */
	test?: boolean;
}

const escapeHtml = (value: string) =>
	value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export type NotificationChannel = {
	notificationId: string;
	name: string;
	notificationType: string;
};

export const listOrganizationChannels = (
	organizationId: string,
): Promise<NotificationChannel[]> =>
	db.query.notifications.findMany({
		where: eq(notifications.organizationId, organizationId),
		columns: { notificationId: true, name: true, notificationType: true },
		orderBy: (n, { asc }) => [asc(n.name)],
	});

/**
 * Sends a title and a list of facts to the organization's channels whose own
 * picks or rules include the event, formatted for each provider. Returns how
 * many channels it used.
 */
export const sendFactsNotification = async (
	organizationId: string,
	message: FactsMessage,
): Promise<number> => {
	const { title, facts } = message;
	if (!message.test && message.event !== "test") {
		await inboxForEvent(organizationId, message.event, {
			title,
			facts,
			projectIds: message.projectIds,
		});
	}
	const plain = facts.map((f) => `${f.name}: ${f.value}`).join("\n");
	const list = await db.query.notifications.findMany({
		where: and(
			eq(notifications.organizationId, organizationId),
			...(message.notificationIds?.length
				? [inArray(notifications.notificationId, message.notificationIds)]
				: []),
		),
		with: {
			email: true,
			discord: true,
			telegram: true,
			slack: true,
			resend: true,
			gotify: true,
			ntfy: true,
			mattermost: true,
			custom: true,
			lark: true,
			pushover: true,
			teams: true,
		},
	});

	const choices = await loadChannelChoices(list.map((n) => n.notificationId));
	const targets = list.filter((notification) =>
		message.test
			? !!message.notificationIds?.length
			: channelHearsEvent(
					notification,
					choices.picked.get(notification.notificationId) ?? null,
					choices.rules.get(notification.notificationId) ?? [],
					message.event,
					message.projectIds,
				),
	);

	let sent = 0;
	for (const notification of targets) {
		const {
			email,
			resend,
			discord,
			telegram,
			slack,
			gotify,
			ntfy,
			mattermost,
			custom,
			lark,
			pushover,
			teams,
		} = notification;
		try {
			if (email || resend) {
				const html = `<h2>${escapeHtml(title)}</h2><table>${facts
					.map(
						(f) =>
							`<tr><td><b>${escapeHtml(f.name)}</b></td><td>${escapeHtml(f.value)}</td></tr>`,
					)
					.join("")}</table>`;
				if (email) await sendEmailNotification(email, title, html);
				if (resend) await sendResendNotification(resend, title, html);
			}
			if (discord) {
				await sendDiscordNotification(discord, {
					title,
					color: 0xf0b232,
					fields: facts.map((f) => ({
						name: f.name,
						value: f.value,
						inline: true,
					})),
					timestamp: new Date().toISOString(),
				});
			}
			if (telegram) {
				await sendTelegramNotification(
					telegram,
					`<b>${escapeHtml(title)}</b>\n\n${facts
						.map((f) => `<b>${escapeHtml(f.name)}:</b> ${escapeHtml(f.value)}`)
						.join("\n")}`,
				);
			}
			if (slack) {
				await sendSlackNotification(slack, {
					channel: slack.channel,
					attachments: [
						{
							color: "#F0B232",
							pretext: `*${title}*`,
							fields: facts.map((f) => ({
								title: f.name,
								value: f.value,
								short: true,
							})),
						},
					],
				});
			}
			if (gotify) await sendGotifyNotification(gotify, title, plain);
			if (ntfy) await sendNtfyNotification(ntfy, title, "key", "", plain);
			if (mattermost) {
				await sendMattermostNotification(mattermost, {
					text: `**${title}**\n\n${facts.map((f) => `**${f.name}:** ${f.value}`).join("\n")}`,
					channel: mattermost.channel,
					username: mattermost.username || "Dokploy",
				});
			}
			if (custom) {
				await sendCustomNotification(custom, {
					title,
					message: plain,
					type: message.event,
					status: "warning",
					...Object.fromEntries(facts.map((f) => [f.name, f.value])),
					timestamp: new Date().toISOString(),
				});
			}
			if (lark) {
				await sendLarkNotification(lark, {
					msg_type: "text",
					content: { text: `${title}\n${plain}` },
				});
			}
			if (pushover) await sendPushoverNotification(pushover, title, plain);
			if (teams) await sendTeamsNotification(teams, { title, facts });
			sent++;
		} catch (error) {
			console.error(`[notify] ${message.event} notification failed`, error);
		}
	}
	return sent;
};
