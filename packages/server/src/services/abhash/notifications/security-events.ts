import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { member, server } from "../../../db/schema";
import { getDokployUrl } from "../../admin";
import { type Fact, sendFactsNotification } from "../notify";

const serverName = async (serverId: string) =>
	(
		await db.query.server.findFirst({
			where: eq(server.serverId, serverId),
			columns: { name: true },
		})
	)?.name ?? serverId;

const link = async (route: string): Promise<Fact[]> => {
	const base = await getDokployUrl().catch(() => "");
	return base ? [{ name: "In Dokploy", value: `${base}${route}` }] : [];
};

export const notifyFirewallDrift = async (
	organizationId: string,
	serverId: string,
	live: Record<string, string>,
) => {
	const name = await serverName(serverId);
	return sendFactsNotification(organizationId, {
		title: `Firewall changed outside Dokploy on ${name}`,
		event: "firewall-drift",
		facts: [
			{ name: "Server", value: name },
			{
				name: "Found",
				value:
					live.UFW !== "active"
						? `ufw is ${live.UFW || "not running"}`
						: "The rules differ from what Dokploy applied",
			},
			{
				name: "What to do",
				value: "Check who changed it, then apply the rules again.",
			},
			...(await link("/dashboard/settings/firewall")),
		],
	});
};

export const notifyFirewallApplied = async (
	organizationId: string,
	serverId: string,
	rules: number,
) => {
	const name = await serverName(serverId);
	return sendFactsNotification(organizationId, {
		title: `Firewall rules applied on ${name}`,
		event: "firewall-changed",
		facts: [
			{ name: "Server", value: name },
			{ name: "Rules", value: String(rules) },
		],
	});
};

export const notifyServerOffline = async (
	organizationId: string,
	serverId: string,
	message: string,
) => {
	const name = await serverName(serverId);
	return sendFactsNotification(organizationId, {
		title: `${name} is offline`,
		event: "server-offline",
		facts: [
			{ name: "Server", value: name },
			{ name: "Error", value: message.slice(0, 500) },
			...(await link("/dashboard/settings/servers")),
		],
	});
};

export const notifyRoleChanged = async (
	organizationId: string,
	change: { email: string; before: string; after: string; by: string },
) =>
	sendFactsNotification(organizationId, {
		title:
			change.after === "admin" || change.after === "owner"
				? `${change.email} is now ${change.after === "admin" ? "an admin" : "the owner"}`
				: `${change.email} changed role`,
		event: "member-role-changed",
		facts: [
			{ name: "Member", value: change.email },
			{ name: "Role", value: `${change.before} to ${change.after}` },
			{ name: "Changed by", value: change.by },
			...(await link("/dashboard/settings/users")),
		],
	});

export const notifyApiKeyCreated = async (
	organizationId: string,
	key: { email: string; name: string },
) =>
	sendFactsNotification(organizationId, {
		title: `New API key for ${key.email}`,
		event: "api-key-created",
		facts: [
			{ name: "Member", value: key.email },
			{ name: "Key", value: key.name || "Unnamed" },
		],
	});

const organizationsOf = async (userId: string) =>
	(
		await db.query.member.findMany({
			where: eq(member.userId, userId),
			columns: { organizationId: true },
		})
	).map((row) => row.organizationId);

export const notifyTwoFactorDisabled = async (
	user: { id: string; email: string },
	ip: string | null,
) => {
	for (const organizationId of await organizationsOf(user.id)) {
		await sendFactsNotification(organizationId, {
			title: `${user.email} turned off 2FA`,
			event: "two-factor-disabled",
			facts: [
				{ name: "Member", value: user.email },
				...(ip ? [{ name: "IP", value: ip }] : []),
			],
		}).catch(() => 0);
	}
};

/** An apply rolled back by its reachability check, or internal traffic being blocked. */
export const notifyFirewallCheckFailed = async (
	organizationId: string,
	serverId: string,
	message: string,
) => {
	const name = await serverName(serverId);
	return sendFactsNotification(organizationId, {
		title: `Firewall broke traffic on ${name}`,
		event: "firewall-drift",
		facts: [
			{ name: "Server", value: name },
			{ name: "Found", value: message.slice(0, 900) },
			...(await link("/dashboard/settings/firewall")),
		],
	});
};
