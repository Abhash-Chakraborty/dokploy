import { db } from "@dokploy/server/db";
import { notifications } from "@dokploy/server/db/schema";
import { queueInbox } from "@dokploy/server/services/abhash/inbox";
import { format } from "date-fns";
import { channelsFor } from "./scope";
import {
	escapeHtml,
	formatTelegramErrorMessage,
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
} from "./utils";

interface Props {
	scheduleName: string;
	serviceName: string;
	projectName: string | null;
	output: string;
	scheduleLink: string;
	organizationId: string;
	projectId: string | null;
}

const SHORT_LIMIT = 800;

export const sendScheduleFailureNotifications = async ({
	scheduleName,
	serviceName,
	projectName,
	output,
	scheduleLink,
	organizationId,
	projectId,
}: Props) => {
	const date = new Date();
	const unixDate = ~~(Number(date) / 1000);
	const title = `Schedule failed: ${scheduleName}`;
	const shortOutput = output.slice(-SHORT_LIMIT);
	const where = projectName ? `${projectName} / ${serviceName}` : serviceName;
	queueInbox(organizationId, "scheduleFailure", {
		title,
		facts: [
			{ name: "Service", value: where },
			{ name: "Output", value: output.slice(-300) },
		],
		projectIds: projectId ? [projectId] : [],
		link: scheduleLink,
	});

	const notificationList = await db.query.notifications.findMany({
		where: channelsFor(
			notifications.scheduleFailure,
			organizationId,
			projectId,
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

	for (const notification of notificationList) {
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
				const html =
					`<h2>${escapeHtml(title)}</h2>` +
					`<p><b>Service:</b> ${escapeHtml(where)}<br/>` +
					`<b>Date:</b> ${escapeHtml(date.toLocaleString())}</p>` +
					`<pre style="white-space:pre-wrap">${escapeHtml(output)}</pre>` +
					`<p><a href="${escapeHtml(scheduleLink)}">Open the schedule</a></p>`;
				if (email) await sendEmailNotification(email, title, html);
				if (resend) await sendResendNotification(resend, title, html);
			}

			if (discord) {
				const decorate = (decoration: string, text: string) =>
					`${discord.decoration ? decoration : ""} ${text}`.trim();
				await sendDiscordNotification(discord, {
					title: decorate(">", "`⏱️` Schedule Failed"),
					color: 0xed4245,
					fields: [
						{
							name: decorate("`🗓️`", "Schedule"),
							value: scheduleName,
							inline: true,
						},
						{
							name: decorate("`⚙️`", "Service"),
							value: where,
							inline: true,
						},
						{
							name: decorate("`📅`", "Date"),
							value: `<t:${unixDate}:D>`,
							inline: true,
						},
						{
							name: decorate("`⌚`", "Time"),
							value: `<t:${unixDate}:t>`,
							inline: true,
						},
						{
							name: decorate("`⚠️`", "Output"),
							value: `\`\`\`${shortOutput}\`\`\``,
						},
						{
							name: decorate("`🧷`", "Schedule"),
							value: `[Open the schedule](${scheduleLink})`,
						},
					],
					timestamp: date.toISOString(),
					footer: {
						text: "Dokploy Schedule Notification",
					},
				});
			}

			if (gotify) {
				const decorate = (decoration: string, text: string) =>
					`${gotify.decoration ? decoration : ""} ${text}\n`;
				await sendGotifyNotification(
					gotify,
					decorate("⏱️", "Schedule Failed"),
					`${decorate("🗓️", `Schedule: ${scheduleName}`)}` +
						`${decorate("⚙️", `Service: ${where}`)}` +
						`${decorate("🕒", `Date: ${date.toLocaleString()}`)}` +
						`${decorate("⚠️", `Output:\n${output}`)}` +
						`${decorate("🔗", `Schedule:\n${scheduleLink}`)}`,
				);
			}

			if (ntfy) {
				await sendNtfyNotification(
					ntfy,
					"Schedule Failed",
					"warning",
					`view, Open schedule, ${scheduleLink}, clear=true;`,
					`🗓️Schedule: ${scheduleName}\n` +
						`⚙️Service: ${where}\n` +
						`🕒Date: ${date.toLocaleString()}\n` +
						`⚠️Output:\n${output}`,
				);
			}

			if (telegram) {
				await sendTelegramNotification(
					telegram,
					`<b>⏱️ Schedule Failed</b>\n\n<b>Schedule:</b> ${escapeHtml(scheduleName)}\n<b>Service:</b> ${escapeHtml(where)}\n<b>Date:</b> ${format(date, "PP")}\n<b>Time:</b> ${format(date, "pp")}\n\n<b>Output:</b>\n<pre>${formatTelegramErrorMessage(output)}</pre>`,
					[[{ text: "Open schedule", url: scheduleLink }]],
				);
			}

			if (slack) {
				await sendSlackNotification(slack, {
					channel: slack.channel,
					attachments: [
						{
							color: "#FF0000",
							pretext: ":warning: *Schedule Failed*",
							fields: [
								{ title: "Schedule", value: scheduleName, short: true },
								{ title: "Service", value: where, short: true },
								{ title: "Time", value: date.toLocaleString(), short: true },
								{
									title: "Output",
									value: `\`\`\`${output}\`\`\``,
									short: false,
								},
								{
									title: "Details",
									value: `<${scheduleLink}|Open the schedule>`,
									short: false,
								},
							],
							mrkdwn_in: ["fields"],
						},
					],
				});
			}

			if (mattermost) {
				await sendMattermostNotification(mattermost, {
					text: `:warning: **Schedule Failed**

**Schedule:** ${scheduleName}
**Service:** ${where}
**Time:** ${date.toLocaleString()}

**Output:**
\`\`\`
${output}
\`\`\`

[Open the schedule](${scheduleLink})`,
					channel: mattermost.channel,
					username: mattermost.username || "Dokploy Bot",
				});
			}

			if (custom) {
				await sendCustomNotification(custom, {
					title: "Schedule Failed",
					message: `Schedule ${scheduleName} failed`,
					scheduleName,
					serviceName,
					projectName,
					output,
					scheduleLink,
					timestamp: date.toISOString(),
					date: date.toLocaleString(),
					status: "error",
					type: "schedule",
				});
			}

			if (lark) {
				await sendLarkNotification(lark, {
					msg_type: "text",
					content: {
						text: `⏱️ ${title}\nService: ${where}\nDate: ${format(date, "PP pp")}\n\n${shortOutput}\n\n${scheduleLink}`,
					},
				});
			}

			if (pushover) {
				await sendPushoverNotification(
					pushover,
					"Schedule Failed",
					`Schedule: ${scheduleName}\nService: ${where}\nDate: ${date.toLocaleString()}\nOutput: ${shortOutput}`,
				);
			}

			if (teams) {
				await sendTeamsNotification(teams, {
					title: "⏱️ Schedule Failed",
					facts: [
						{ name: "Schedule", value: scheduleName },
						{ name: "Service", value: where },
						{ name: "Date", value: format(date, "PP pp") },
						{ name: "Output", value: shortOutput },
					],
					potentialAction: {
						type: "Action.OpenUrl",
						title: "Open the schedule",
						url: scheduleLink,
					},
				});
			}
		} catch (error) {
			console.log(error);
		}
	}
};
