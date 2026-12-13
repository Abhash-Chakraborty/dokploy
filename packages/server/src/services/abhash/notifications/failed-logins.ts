import { eq } from "drizzle-orm";
import { IS_CLOUD } from "../../../constants";
import { db } from "../../../db";
import { member, user } from "../../../db/schema";
import { sendFactsNotification } from "../notify";

export const FAILED_LOGIN_LIMIT = 5;
export const FAILED_LOGIN_WINDOW_MS = 10 * 60_000;

/**
 * Counts failed sign-ins per email and per IP in a sliding window, and says
 * when a key reaches the limit. One alert per key per window, so a password
 * spray does not become one message per attempt. In memory: a restart starts
 * the count again, which only delays an alert.
 */
export class FailedLoginTracker {
	private hits = new Map<string, number[]>();
	private quietUntil = new Map<string, number>();

	constructor(
		private limit = FAILED_LOGIN_LIMIT,
		private windowMs = FAILED_LOGIN_WINDOW_MS,
	) {}

	/** Records one failure; returns the count when this one should alert. */
	record(key: string, now: number): number | null {
		const recent = (this.hits.get(key) ?? []).filter(
			(at) => now - at < this.windowMs,
		);
		recent.push(now);
		this.hits.set(key, recent);
		if (this.hits.size > 10_000) this.prune(now);
		if (recent.length < this.limit) return null;
		if ((this.quietUntil.get(key) ?? 0) > now) return null;
		this.quietUntil.set(key, now + this.windowMs);
		return recent.length;
	}

	private prune(now: number) {
		for (const [key, times] of this.hits) {
			if (times.every((at) => now - at >= this.windowMs)) this.hits.delete(key);
		}
		for (const [key, until] of this.quietUntil) {
			if (until <= now) this.quietUntil.delete(key);
		}
	}
}

const tracker = new FailedLoginTracker();

const organizationsFor = async (email: string | null) => {
	const account = email
		? await db.query.user.findFirst({
				where: eq(user.email, email.toLowerCase()),
				columns: { id: true },
			})
		: undefined;
	if (account) {
		return (
			await db.query.member.findMany({
				where: eq(member.userId, account.id),
				columns: { organizationId: true },
			})
		).map((row) => row.organizationId);
	}
	// An unknown email or a spray from one IP has no organization to point at.
	// Self-hosted, every organization belongs to the same people; in the cloud
	// it would tell strangers about each other's attempts.
	if (IS_CLOUD) return [];
	return (await db.query.organization.findMany({ columns: { id: true } })).map(
		(row) => row.id,
	);
};

export const recordFailedSignIn = async (attempt: {
	email: string | null;
	ip: string | null;
	method: string;
	now?: number;
}) => {
	const now = attempt.now ?? Date.now();
	const crossed: Array<{ by: "email" | "ip"; value: string; count: number }> =
		[];
	if (attempt.email) {
		const count = tracker.record(`email:${attempt.email.toLowerCase()}`, now);
		if (count) crossed.push({ by: "email", value: attempt.email, count });
	}
	if (attempt.ip) {
		const count = tracker.record(`ip:${attempt.ip}`, now);
		if (count) crossed.push({ by: "ip", value: attempt.ip, count });
	}
	for (const hit of crossed) {
		const organizations = await organizationsFor(
			hit.by === "email" ? hit.value : null,
		);
		for (const organizationId of organizations) {
			await sendFactsNotification(organizationId, {
				title:
					hit.by === "email"
						? `Repeated failed sign-ins for ${hit.value}`
						: `Repeated failed sign-ins from ${hit.value}`,
				event: "failed-logins",
				facts: [
					{
						name: "Attempts",
						value: `${hit.count} in the last ${FAILED_LOGIN_WINDOW_MS / 60_000} minutes`,
					},
					...(attempt.email ? [{ name: "Email", value: attempt.email }] : []),
					...(attempt.ip ? [{ name: "IP", value: attempt.ip }] : []),
					{ name: "Method", value: attempt.method },
				],
			}).catch(() => 0);
		}
	}
	return crossed;
};
