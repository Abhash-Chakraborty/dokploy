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

export type Fact = { name: string; value: string };

export interface FactsMessage {
	title: string;
	facts: Fact[];
	/** Machine-readable kind for custom webhooks, e.g. "vault-secret-expiry". */
	type: string;
	/** Restrict to these channels; empty or missing means every channel. */
	notificationIds?: string[];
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
 * Sends a title and a list of facts to an organization's notification
 * channels, formatted for each provider. For events that have no toggle of
 * their own in the notification settings. Returns how many channels it used.
 */
export const sendFactsNotification = async (
	organizationId: string,
	message: FactsMessage,
): Promise<number> => {
	const { title, facts } = message;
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

	let sent = 0;
	for (const notification of list) {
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
					type: message.type,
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
			console.error(`[notify] ${message.type} notification failed`, error);
		}
	}
	return sent;
};
