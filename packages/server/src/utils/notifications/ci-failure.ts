import { db } from "@dokploy/server/db";
import { notifications } from "@dokploy/server/db/schema";
import { queueInbox } from "@dokploy/server/services/abhash/inbox";
import { format } from "date-fns";
import { channelsFor } from "./scope";
import {
	escapeHtml,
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

export type CiAlertKind = "failed" | "repeated";

export interface CiAlert {
	kind: CiAlertKind;
	organizationId: string;
	/** Projects whose services build from this repository; empty for none. */
	projectIds: string[];
	repo: string;
	workflow: string;
	job: string;
	branch: string;
	cause: string;
	streak?: number;
	link: string;
}

const channelQuery = {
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
} as const;

const findChannels = (where: ReturnType<typeof channelsFor>) =>
	db.query.notifications.findMany({ where, with: channelQuery });

/** Every channel that covers at least one of the projects, once each. */
const channelsForAlert = async (alert: CiAlert) => {
	const event =
		alert.kind === "failed"
			? notifications.ciFailure
			: notifications.ciFailingRepeatedly;
	const scopes = alert.projectIds.length > 0 ? alert.projectIds : [null];
	const seen = new Map<
		string,
		Awaited<ReturnType<typeof findChannels>>[number]
	>();
	for (const projectId of scopes) {
		for (const n of await findChannels(
			channelsFor(event, alert.organizationId, projectId),
		))
			seen.set(n.notificationId, n);
	}
	return [...seen.values()];
};

export const ciAlertText = (alert: CiAlert) => {
	const title =
		alert.kind === "failed"
			? `CI failed: ${alert.repo} · ${alert.job}`
			: `Failing ${alert.streak ?? 3} times in a row: ${alert.repo} · ${alert.job}`;
	const fields = [
		{ name: "Repository", value: alert.repo },
		{ name: "Workflow", value: alert.workflow },
		{ name: "Job", value: alert.job },
		{ name: "Branch", value: alert.branch },
		{ name: "Cause", value: alert.cause },
	];
	return { title, fields };
};

export const sendCiAlert = async (alert: CiAlert) => {
	const date = new Date();
	const { title, fields } = ciAlertText(alert);
	queueInbox(
		alert.organizationId,
		alert.kind === "failed" ? "ciFailure" : "ciFailingRepeatedly",
		{ title, facts: fields, projectIds: alert.projectIds, link: alert.link },
	);
	const plain = fields.map((f) => `${f.name}: ${f.value}`).join("\n");
	for (const n of await channelsForAlert(alert)) {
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
		} = n;
		try {
			if (email || resend) {
				const html =
					`<h2>${escapeHtml(title)}</h2><p>` +
					fields
						.map((f) => `<b>${f.name}:</b> ${escapeHtml(f.value)}`)
						.join("<br/>") +
					`</p><p><a href="${escapeHtml(alert.link)}">Open the job</a></p>`;
				if (email) await sendEmailNotification(email, title, html);
				if (resend) await sendResendNotification(resend, title, html);
			}
			if (discord) {
				await sendDiscordNotification(discord, {
					title,
					color: 0xed4245,
					fields: [
						...fields.map((f) => ({
							name: f.name,
							value: f.value.slice(0, 1000),
							inline: f.name !== "Cause",
						})),
						{ name: "Job", value: `[Open the job](${alert.link})` },
					],
					timestamp: date.toISOString(),
					footer: { text: "Dokploy CI" },
				});
			}
			if (gotify)
				await sendGotifyNotification(gotify, title, `${plain}\n${alert.link}`);
			if (ntfy) {
				await sendNtfyNotification(
					ntfy,
					title,
					"warning",
					`view, Open job, ${alert.link}, clear=true;`,
					plain,
				);
			}
			if (telegram) {
				await sendTelegramNotification(
					telegram,
					`<b>${escapeHtml(title)}</b>\n\n${fields
						.map((f) => `<b>${f.name}:</b> ${escapeHtml(f.value)}`)
						.join("\n")}`,
					[[{ text: "Open job", url: alert.link }]],
				);
			}
			if (slack) {
				await sendSlackNotification(slack, {
					channel: slack.channel,
					attachments: [
						{
							color: "#FF0000",
							pretext: `:x: *${title}*`,
							fields: [
								...fields.map((f) => ({
									title: f.name,
									value: f.value,
									short: f.name !== "Cause",
								})),
								{
									title: "Details",
									value: `<${alert.link}|Open the job>`,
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
					text: `**${title}**\n\n${fields
						.map((f) => `**${f.name}:** ${f.value}`)
						.join("\n")}\n\n[Open the job](${alert.link})`,
					channel: mattermost.channel,
					username: mattermost.username || "Dokploy Bot",
				});
			}
			if (custom) {
				await sendCustomNotification(custom, {
					title,
					message: alert.cause,
					repo: alert.repo,
					workflow: alert.workflow,
					job: alert.job,
					branch: alert.branch,
					link: alert.link,
					timestamp: date.toISOString(),
					date: date.toLocaleString(),
					status: "error",
					type:
						alert.kind === "failed" ? "ci-failure" : "ci-failing-repeatedly",
				});
			}
			if (lark) {
				await sendLarkNotification(lark, {
					msg_type: "text",
					content: {
						text: `${title}\n${plain}\nDate: ${format(date, "PP pp")}\n${alert.link}`,
					},
				});
			}
			if (pushover) await sendPushoverNotification(pushover, title, plain);
			if (teams) {
				await sendTeamsNotification(teams, {
					title,
					facts: fields,
					potentialAction: {
						type: "Action.OpenUrl",
						title: "Open the job",
						url: alert.link,
					},
				});
			}
		} catch (error) {
			console.error("[ci] alert failed", error);
		}
	}
};
