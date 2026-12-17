import { TRPCError } from "@trpc/server";
import { and, desc, eq, gt, inArray, isNull, lte, or } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashDevopsAccess,
	type DevopsArea,
	member,
	session as sessionTable,
	user,
} from "../../../db/schema";
import {
	isSessionFresh,
	SENSITIVE_VERIFICATION_REQUIRED,
} from "../../sensitive-action";
import { matchesPattern } from "../agents/policy";
import { pushInbox } from "../inbox";

export type { DevopsArea };

export const DEVOPS_AREAS: Record<
	DevopsArea,
	{ label: string; description: string }
> = {
	shell: {
		label: "Shell",
		description:
			"Terminals on servers and the host, commands across servers, Ansible, host-level schedules and files inside containers and volumes.",
	},
	network: {
		label: "Network and security",
		description:
			"Secure network (Tailscale, NetBird, Headscale rules), firewall, SSH and fail2ban settings, Traefik, tunnels and DNS connections.",
	},
	platform: {
		label: "Platform",
		description:
			"Dokploy server settings, servers, recovery, platform backups, cleanup, Docker objects and CI runner settings.",
	},
	access: {
		label: "Access and secrets",
		description:
			"Grants, roles, single sign-on, SCIM, agents, and revealing or exporting vault secrets.",
	},
};

export const ALL_AREAS = Object.keys(DEVOPS_AREAS) as DevopsArea[];

type Rule = {
	pattern: string;
	area: DevopsArea;
	// Queries are gated too: reading is already the risk (files, terminal
	// output, environment of the edge proxy).
	reads?: boolean;
};

/**
 * The procedures behind each area. Everything else stays with the normal
 * role checks: day-to-day project work (deploys, domains, variables, app
 * secrets) must not need DevOps. First match wins, so narrower areas come
 * first. A key added to a router that belongs here has to be added too.
 * Host-level schedules are checked in assertHostScheduleAccess, which every
 * schedule route already calls with the stored type.
 */
export const DEVOPS_RULES: Rule[] = [
	...[
		"localTerminal.*",
		"hostAccess.*",
		"ansible.run",
		"fleet.run",
		"fleet.acceptHostKey",
		"docker.listContainerFiles",
		"docker.readContainerFile",
		"docker.uploadFileToContainer",
		"docker.writeContainerFile",
		"docker.deleteContainerFile",
		"dockerVolume.listVolumeFiles",
		"dockerVolume.readVolumeFile",
		"dockerVolume.writeVolumeFile",
		"dockerVolume.deleteVolumeFile",
	].map((pattern) => ({ pattern, area: "shell" as const, reads: true })),
	...[
		"ansible.*",
		"sshKey.*",
		"settings.saveSSHPrivateKey",
		"settings.cleanSSHPrivateKey",
	].map((pattern) => ({ pattern, area: "shell" as const })),
	{ pattern: "settings.readTraefikEnv", area: "network", reads: true },
	...[
		"secureNetwork.*",
		"mesh.*",
		"firewall.*",
		"serverSecurity.*",
		"securityCenter.*",
		"cloudflareTunnel.*",
		"forwardAuth.*",
		"middlewares.*",
		"dnsSetup.connectCloudflare",
		"dnsSetup.checkCloudflareToken",
		"dnsSetup.removeDomainRecord",
		"fleet.setEdgeForwarding",
		"fleet.setPublicAddress",
		"fleet.detectPublicAddress",
		"baseline.*",
		"settings.reloadTraefik",
		"settings.fixCertificateConflicts",
		"settings.toggleDashboard",
		"settings.assignDomainServer",
		"settings.updateTraefikConfig",
		"settings.updateWebServerTraefikConfig",
		"settings.updateMiddlewareTraefikConfig",
		"settings.updateTraefikFile",
		"settings.updateServerIp",
		"settings.writeTraefikEnv",
		"settings.togglePanelPort",
		"settings.toggleRequests",
		"settings.updateTraefikPorts",
		"settings.updateTraefik",
	].map((pattern) => ({ pattern, area: "network" as const })),
	...[
		"agents.*",
		"access.*",
		"customRole.*",
		"abhashSso.*",
		"abhashScim.*",
		"secretMirror.*",
		"secrets.*",
		"vault.reveal",
		"vault.exportRecoveryKit",
		"vault.importRecoveryKit",
		"vault.setCredentialEncryption",
		"vault.setEnabled",
		"vault.setAccess",
		"vault.remove",
		"organization.updateMemberRole",
		"organization.updateSensitiveActionVerification",
		"organization.delete",
		"settings.updateAuthMethods",
		"devops.decide",
		"devops.grant",
		"devops.end",
	].map((pattern) => ({ pattern, area: "access" as const })),
	...[
		"settings.*",
		"server.*",
		"cluster.*",
		"admin.*",
		"recovery.*",
		"backupCrypt.*",
		"abhashBackups.*",
		"cleanup.*",
		"upkeep.*",
		"engines.*",
		"platformDefaults.*",
		"logDrain.*",
		"licenseKey.*",
		"fleet.*",
		"network.*",
		"dockerImage.removeImage",
		"dockerVolume.removeVolume",
		"docker.removeContainer",
		"docker.killContainer",
		"ci.saveSettings",
		"ci.prepareMac",
		"ci.syncSecrets",
	].map((pattern) => ({ pattern, area: "platform" as const })),
];

/** The DevOps area a call falls in, or null when the normal checks are enough. */
export const devopsAreaOf = (
	path: string,
	type: "query" | "mutation" | "subscription",
): DevopsArea | null => {
	const rule = DEVOPS_RULES.find((r) => matchesPattern(r.pattern, path));
	if (!rule) return null;
	return type === "mutation" || rule.reads ? rule.area : null;
};

const activeWhere = (organizationId: string, userId: string) =>
	and(
		eq(abhashDevopsAccess.organizationId, organizationId),
		eq(abhashDevopsAccess.userId, userId),
		eq(abhashDevopsAccess.status, "active"),
		or(
			isNull(abhashDevopsAccess.expiresAt),
			gt(abhashDevopsAccess.expiresAt, new Date()),
		),
	);

const roleOf = async (organizationId: string, userId: string) =>
	(
		await db.query.member.findFirst({
			where: and(
				eq(member.organizationId, organizationId),
				eq(member.userId, userId),
			),
			columns: { role: true },
		})
	)?.role ?? null;

/** The areas a person may use right now, and whether that is as owner. */
export const devopsAccessOf = async (
	organizationId: string,
	userId: string,
): Promise<{ owner: boolean; areas: DevopsArea[]; until: Date | null }> => {
	if ((await roleOf(organizationId, userId)) === "owner") {
		return { owner: true, areas: ALL_AREAS, until: null };
	}
	const rows = await db.query.abhashDevopsAccess.findMany({
		where: activeWhere(organizationId, userId),
	});
	const areas = [...new Set(rows.flatMap((r) => r.areas))];
	const standing = rows.some((r) => !r.expiresAt);
	const until = standing
		? null
		: rows.reduce<Date | null>(
				(latest, r) =>
					r.expiresAt && (!latest || r.expiresAt > latest)
						? r.expiresAt
						: latest,
				null,
			);
	return { owner: false, areas, until };
};

export type DevopsCaller = {
	userId: string;
	organizationId: string;
	sessionId?: string | null;
	/** An API key or agent made the call. */
	viaKey: boolean;
};

const deny = (message: string) => new TRPCError({ code: "FORBIDDEN", message });

/**
 * The cause of a refusal the person can fix by asking for access. The API
 * passes the area on, so the dashboard can open the request form for it.
 */
export class DevopsAccessNeeded extends Error {
	constructor(readonly area: DevopsArea) {
		super(`DevOps access needed: ${area}`);
		this.name = "DevopsAccessNeeded";
	}
}

export const devopsAreaOfError = (cause: unknown): DevopsArea | null =>
	cause instanceof Error && cause.name === "DevopsAccessNeeded"
		? (cause as DevopsAccessNeeded).area
		: null;

/**
 * Lets the call through only for a person, in the dashboard, who holds the
 * area: the owner, someone with a DevOps mark, or someone with an approved
 * grant that has not expired. Anyone but the owner also confirms it is them
 * (password, 2FA code or passkey) within the last few minutes. Keys and
 * agents never pass, the owner's included: these areas change what the
 * servers and the people on them can do, which an AI tool must not decide.
 */
export const assertDevops = async (
	caller: DevopsCaller,
	area: DevopsArea,
): Promise<void> => {
	const label = DEVOPS_AREAS[area].label;
	if (caller.viaKey) {
		throw deny(
			`${label} is DevOps-only and can't be used with an API key or agent. A person has to do this in the dashboard.`,
		);
	}
	const access = await devopsAccessOf(caller.organizationId, caller.userId);
	if (!access.areas.includes(area)) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: `${label} needs DevOps access. Ask the owner for it.`,
			cause: new DevopsAccessNeeded(area),
		});
	}
	if (!caller.sessionId) throw deny(`${label} needs a signed-in session.`);
	const row = await db.query.session.findFirst({
		where: eq(sessionTable.id, caller.sessionId),
		columns: {
			createdAt: true,
			sensitiveVerifiedAt: true,
			impersonatedBy: true,
		},
	});
	if (!row) throw deny(`${label} needs a signed-in session.`);
	if (row.impersonatedBy) {
		throw deny(`${label} can't be used while impersonating someone.`);
	}
	if (!access.owner && !isSessionFresh(row)) {
		throw deny(SENSITIVE_VERIFICATION_REQUIRED);
	}
};

/** Same check for WebSocket handlers, which can only close the socket. */
export const devopsDenialOverWss = async (
	caller: DevopsCaller,
	area: DevopsArea,
): Promise<string | null> => {
	try {
		await assertDevops(caller, area);
		return null;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return message === SENSITIVE_VERIFICATION_REQUIRED
			? "Confirm it's you first, then open the terminal again."
			: message;
	}
};

export const DURATIONS = [30, 60, 240, 1440] as const;

export const DEVOPS_PAGE = "/dashboard/settings/devops";

export const areaLabels = (areas: DevopsArea[]) =>
	areas.map((a) => DEVOPS_AREAS[a]?.label ?? a).join(", ");

export const durationLabel = (minutes: number | null) => {
	if (minutes === null) return "Until removed";
	if (minutes < 60) return `${minutes} minutes`;
	if (minutes < 1440) return `${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
	return `${minutes / 1440} day${minutes === 1440 ? "" : "s"}`;
};

const usersById = async (ids: string[]) => {
	if (ids.length === 0) return new Map<string, string>();
	const rows = await db.query.user.findMany({
		where: inArray(user.id, ids),
		columns: { id: true, email: true },
	});
	return new Map(rows.map((r) => [r.id, r.email]));
};

/** Ends grants whose time is up, so the list shows them as ended, and tells the people who had them. */
export const expireDevopsAccess = async () => {
	const ended = await db
		.update(abhashDevopsAccess)
		.set({ status: "ended" })
		.where(
			and(
				eq(abhashDevopsAccess.status, "active"),
				lte(abhashDevopsAccess.expiresAt, new Date()),
			),
		)
		.returning();
	for (const row of ended) {
		await pushInbox(
			row.organizationId,
			{ userIds: [row.userId] },
			{
				event: "devops-access-ended",
				title: "Your DevOps access has ended",
				facts: [{ name: "Areas", value: areaLabels(row.areas) }],
				link: DEVOPS_PAGE,
				ref: row.id,
			},
		);
	}
};

export const listDevopsAccess = async (organizationId: string) => {
	await expireDevopsAccess();
	const rows = await db.query.abhashDevopsAccess.findMany({
		where: eq(abhashDevopsAccess.organizationId, organizationId),
		orderBy: [desc(abhashDevopsAccess.createdAt)],
		limit: 100,
	});
	const emails = await usersById([
		...new Set(
			rows
				.flatMap((r) => [r.userId, r.decidedBy, r.createdBy])
				.filter((id): id is string => !!id),
		),
	]);
	return rows.map((r) => ({
		...r,
		email: emails.get(r.userId) ?? r.userId,
		decidedByEmail: r.decidedBy ? (emails.get(r.decidedBy) ?? null) : null,
	}));
};

export const findDevopsAccess = async (organizationId: string, id: string) => {
	const row = await db.query.abhashDevopsAccess.findFirst({
		where: and(
			eq(abhashDevopsAccess.organizationId, organizationId),
			eq(abhashDevopsAccess.id, id),
		),
	});
	if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
	return row;
};

const expiryOf = (minutes: number | null) =>
	minutes ? new Date(Date.now() + minutes * 60_000) : null;

export const requestDevopsAccess = async (input: {
	organizationId: string;
	userId: string;
	areas: DevopsArea[];
	minutes: number;
	reason: string;
}) => {
	const [row] = await db
		.insert(abhashDevopsAccess)
		.values({
			organizationId: input.organizationId,
			userId: input.userId,
			areas: input.areas,
			status: "pending",
			reason: input.reason,
			minutes: input.minutes,
			createdBy: input.userId,
		})
		.returning();
	return row!;
};

export const decideDevopsAccess = async (input: {
	organizationId: string;
	id: string;
	approve: boolean;
	decidedBy: string;
	areas?: DevopsArea[];
	minutes?: number;
}) => {
	const row = await findDevopsAccess(input.organizationId, input.id);
	if (row.status !== "pending") {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "This request was already decided",
		});
	}
	const minutes = input.minutes ?? row.minutes ?? 60;
	const [updated] = await db
		.update(abhashDevopsAccess)
		.set({
			status: input.approve ? "active" : "denied",
			areas: input.areas?.length ? input.areas : row.areas,
			minutes,
			expiresAt: input.approve ? expiryOf(minutes) : null,
			decidedBy: input.decidedBy,
			decidedAt: new Date(),
		})
		.where(eq(abhashDevopsAccess.id, row.id))
		.returning();
	return updated!;
};

/** A grant made without a request. No `minutes` makes it a standing DevOps mark. */
export const grantDevopsAccess = async (input: {
	organizationId: string;
	userId: string;
	areas: DevopsArea[];
	minutes: number | null;
	reason?: string;
	grantedBy: string;
}) => {
	const [row] = await db
		.insert(abhashDevopsAccess)
		.values({
			organizationId: input.organizationId,
			userId: input.userId,
			areas: input.areas,
			status: "active",
			reason: input.reason ?? null,
			minutes: input.minutes,
			expiresAt: expiryOf(input.minutes),
			createdBy: input.grantedBy,
			decidedBy: input.grantedBy,
			decidedAt: new Date(),
		})
		.returning();
	return row!;
};

export const endDevopsAccess = async (input: {
	organizationId: string;
	id: string;
	endedBy: string;
}) => {
	const row = await findDevopsAccess(input.organizationId, input.id);
	const [updated] = await db
		.update(abhashDevopsAccess)
		.set({
			status: row.status === "pending" ? "denied" : "ended",
			expiresAt: row.status === "active" ? new Date() : row.expiresAt,
			decidedBy: row.decidedBy ?? input.endedBy,
			decidedAt: row.decidedAt ?? new Date(),
		})
		.where(eq(abhashDevopsAccess.id, row.id))
		.returning();
	return updated!;
};
