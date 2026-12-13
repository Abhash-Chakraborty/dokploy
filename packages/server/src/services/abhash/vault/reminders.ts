import { eq, isNotNull, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../../db";
import { type AbhashSecretReminders, abhashSecret } from "../../../db/schema";
import { getDokployUrl } from "../../admin";
import { getSetting, isFlagEnabled, setSetting } from "../flags";
import { defineJob } from "../jobs/registry";
import { sendFactsNotification } from "../notify";

const DAY = 86_400_000;

export type ReminderKind = "expiry" | "rotation";

export type SecretStatus =
	| "expired"
	| "expiring"
	| "rotation-overdue"
	| "rotation-due"
	| "ok";

type ReminderFields = {
	createdAt: Date;
	valueUpdatedAt: Date | null;
	rotatedAt: Date | null;
	expiresAt: Date | null;
	rotateEveryDays: number | null;
	reminders?: AbhashSecretReminders | null;
};

export type ReminderSettings = {
	leadDays: number;
	/** Empty sends to every channel in the organization. */
	notificationIds: string[];
};

export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = {
	leadDays: 14,
	notificationIds: [],
};

const settingsKey = (organizationId: string) =>
	`vault.reminders.${organizationId}`;

export const getReminderSettings = async (
	organizationId: string,
): Promise<ReminderSettings> => ({
	...DEFAULT_REMINDER_SETTINGS,
	...(await getSetting<Partial<ReminderSettings>>(
		settingsKey(organizationId),
		{},
	)),
});

export const setReminderSettings = (
	organizationId: string,
	settings: ReminderSettings,
	userId: string,
): Promise<void> => setSetting(settingsKey(organizationId), settings, userId);

/** When the value last changed, whether in Dokploy or, per "Mark rotated", at its source. */
export const lastRotatedAt = (secret: ReminderFields) =>
	new Date(
		Math.max(
			secret.createdAt.getTime(),
			secret.valueUpdatedAt?.getTime() ?? 0,
			secret.rotatedAt?.getTime() ?? 0,
		),
	);

export const rotationDueAt = (secret: ReminderFields) =>
	secret.rotateEveryDays
		? new Date(lastRotatedAt(secret).getTime() + secret.rotateEveryDays * DAY)
		: null;

export type DueReminder = {
	kind: ReminderKind;
	dueAt: Date;
	overdue: boolean;
	/** Stored once sent, so each stage of each due date notifies once. */
	key: string;
};

/** Reminders that are due now and have not been sent yet. */
export const dueReminders = (
	secret: ReminderFields,
	now: Date,
	leadDays: number,
): DueReminder[] => {
	const due: DueReminder[] = [];
	const check = (kind: ReminderKind, dueAt: Date | null) => {
		if (!dueAt) return;
		if (dueAt.getTime() - now.getTime() > leadDays * DAY) return;
		const overdue = dueAt.getTime() <= now.getTime();
		const key = `${dueAt.toISOString()}|${overdue ? "overdue" : "soon"}`;
		if (secret.reminders?.[kind] === key) return;
		due.push({ kind, dueAt, overdue, key });
	};
	check("expiry", secret.expiresAt);
	check("rotation", rotationDueAt(secret));
	return due;
};

export const secretStatus = (
	secret: ReminderFields,
	now: Date,
	leadDays: number,
): SecretStatus => {
	const soon = (at: Date | null) =>
		!!at && at.getTime() - now.getTime() <= leadDays * DAY;
	const past = (at: Date | null) => !!at && at.getTime() <= now.getTime();
	const rotation = rotationDueAt(secret);
	if (past(secret.expiresAt)) return "expired";
	if (past(rotation)) return "rotation-overdue";
	if (soon(secret.expiresAt)) return "expiring";
	if (soon(rotation)) return "rotation-due";
	return "ok";
};

const describe = (reminder: DueReminder, now: Date) => {
	const days = Math.round(
		Math.abs(reminder.dueAt.getTime() - now.getTime()) / DAY,
	);
	const span = days === 0 ? "today" : `${days} day${days === 1 ? "" : "s"}`;
	if (reminder.kind === "expiry") {
		return reminder.overdue
			? `Expired ${days === 0 ? "today" : `${span} ago`}`
			: `Expires in ${span}`;
	}
	return reminder.overdue
		? `Rotation was due ${days === 0 ? "today" : `${span} ago`}`
		: `Rotation due in ${span}`;
};

export const secretRemindersJob = defineJob({
	type: "vault.secret-reminders",
	queue: "abhash-infra",
	input: z.object({}).default({}),
	title: () => "Remind about expiring secrets and due rotations",
	timeoutMs: 10 * 60_000,
	ephemeral: (result) =>
		((result as { sent?: number } | null)?.sent ?? 0) === 0,
	run: async ({ log }) => {
		if (!(await isFlagEnabled("vault.enabled"))) {
			await log("The vault is off; nothing to check");
			return { sent: 0 };
		}
		const now = new Date();
		const baseUrl = await getDokployUrl().catch(() => null);
		const secrets = await db.query.abhashSecret.findMany({
			where: or(
				isNotNull(abhashSecret.expiresAt),
				isNotNull(abhashSecret.rotateEveryDays),
			),
		});
		const settings = new Map<string, ReminderSettings>();
		let sent = 0;
		for (const secret of secrets) {
			let orgSettings = settings.get(secret.organizationId);
			if (!orgSettings) {
				orgSettings = await getReminderSettings(secret.organizationId);
				settings.set(secret.organizationId, orgSettings);
			}
			const due = dueReminders(secret, now, orgSettings.leadDays);
			if (due.length === 0) continue;
			const reminders: AbhashSecretReminders = { ...(secret.reminders ?? {}) };
			for (const reminder of due) {
				const summary = describe(reminder, now);
				const channels = await sendFactsNotification(secret.organizationId, {
					title: `${secret.name}: ${summary.toLowerCase()}`,
					event:
						reminder.kind === "expiry"
							? "vault-secret-expiry"
							: "vault-secret-rotation",
					notificationIds: orgSettings.notificationIds,
					facts: [
						{ name: "Secret", value: secret.name },
						{ name: "Status", value: summary },
						{
							name: reminder.kind === "expiry" ? "Expires" : "Rotate by",
							value: reminder.dueAt.toISOString().slice(0, 10),
						},
						...(baseUrl
							? [{ name: "Open", value: `${baseUrl}/dashboard/vault` }]
							: []),
					],
				});
				await log(
					`${secret.name}: ${summary}; sent to ${channels} channel${channels === 1 ? "" : "s"}`,
				);
				// Recorded even with no channel, so adding one later does not
				// replay every old reminder at once.
				reminders[reminder.kind] = reminder.key;
				sent += channels;
			}
			await db
				.update(abhashSecret)
				.set({ reminders })
				.where(eq(abhashSecret.id, secret.id));
		}
		return { sent };
	},
});
