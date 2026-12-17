export type NotifyEventGroup =
	"deploys" | "backups" | "servers" | "security" | "access" | "ci" | "vault";

/**
 * project: the event belongs to one project and project limits apply.
 * server: about a server or the Dokploy host. org: about the organization.
 */
export type NotifyEventScope = "project" | "server" | "org";

export type NotifyEventDefinition = {
	key: string;
	label: string;
	group: NotifyEventGroup;
	description: string;
	scope: NotifyEventScope;
	/** Upstream events are switches on the channel row. */
	column?: boolean;
	/**
	 * What a channel that never picked fork events receives, so upgrading
	 * changes nothing: every channel, the channels with this switch on, or
	 * none (events that are new and opt-in).
	 */
	legacy?: "all" | "none" | { column: string };
	/**
	 * Also put in the bell's inbox: for owners and admins, or for everyone
	 * who can open the project. Routine successes stay out so the inbox only
	 * holds what someone should look at.
	 */
	inbox?: {
		audience: "admins" | "project";
		severity: "info" | "warning" | "critical";
		link: string;
	};
};

export const NOTIFY_EVENT_GROUPS: { key: NotifyEventGroup; label: string }[] = [
	{ key: "deploys", label: "Deploys" },
	{ key: "backups", label: "Backups" },
	{ key: "servers", label: "Servers" },
	{ key: "security", label: "Security" },
	{ key: "access", label: "Sign-ins and access" },
	{ key: "ci", label: "CI" },
	{ key: "vault", label: "Vault" },
];

export const NOTIFY_EVENTS = [
	{
		key: "appDeploy",
		label: "App deployed",
		group: "deploys",
		description: "An app or compose service finished deploying.",
		scope: "project",
		column: true,
	},
	{
		key: "appBuildError",
		label: "Build failed",
		group: "deploys",
		description: "A build or deploy failed.",
		scope: "project",
		inbox: {
			audience: "project",
			severity: "warning",
			link: "/dashboard/deployments",
		},
		column: true,
	},
	{
		key: "containerHealth",
		label: "Crash loop",
		group: "deploys",
		description: "A container keeps restarting or fails its health check.",
		scope: "project",
		inbox: {
			audience: "project",
			severity: "critical",
			link: "/dashboard/system-health",
		},
		column: true,
	},
	{
		key: "scheduleFailure",
		label: "Schedule failed",
		group: "deploys",
		description: "A scheduled job exited with an error.",
		scope: "project",
		inbox: {
			audience: "project",
			severity: "warning",
			link: "/dashboard/schedules",
		},
		column: true,
	},
	{
		key: "databaseBackup",
		label: "Database backup",
		group: "backups",
		description: "A database backup finished or failed.",
		scope: "project",
		inbox: {
			audience: "project",
			severity: "warning",
			link: "/dashboard/backups",
		},
		column: true,
	},
	{
		key: "volumeBackup",
		label: "Volume backup",
		group: "backups",
		description: "A volume backup finished or failed.",
		scope: "project",
		inbox: {
			audience: "project",
			severity: "warning",
			link: "/dashboard/backups",
		},
		column: true,
	},
	{
		key: "dokployBackup",
		label: "Dokploy backup",
		group: "backups",
		description: "Dokploy's own backup finished or failed.",
		scope: "org",
		inbox: {
			audience: "admins",
			severity: "critical",
			link: "/dashboard/settings/backups",
		},
		column: true,
	},
	{
		key: "recovery-drill-failed",
		label: "Recovery drill failed",
		group: "backups",
		description: "Restoring Dokploy's latest backup in a test run failed.",
		scope: "org",
		inbox: {
			audience: "admins",
			severity: "critical",
			link: "/dashboard/recovery",
		},
		legacy: { column: "dokployBackup" },
	},
	{
		key: "dokployRestart",
		label: "Dokploy restarted",
		group: "servers",
		description: "The Dokploy server started again.",
		scope: "org",
		column: true,
	},
	{
		key: "dockerCleanup",
		label: "Docker cleanup",
		group: "servers",
		description: "Unused images, volumes and build cache were removed.",
		scope: "server",
		column: true,
	},
	{
		key: "serverThreshold",
		label: "CPU or memory high",
		group: "servers",
		description: "A server went over its CPU or memory threshold.",
		scope: "server",
		inbox: {
			audience: "admins",
			severity: "warning",
			link: "/dashboard/monitoring",
		},
		column: true,
	},
	{
		key: "disk-almost-full",
		label: "Disk almost full",
		group: "servers",
		description: "A server's disk stayed over the limit after cleanup.",
		scope: "server",
		inbox: {
			audience: "admins",
			severity: "warning",
			link: "/dashboard/upkeep",
		},
		legacy: { column: "serverThreshold" },
	},
	{
		key: "server-offline",
		label: "Server offline",
		group: "servers",
		description: "Dokploy can no longer reach a server over SSH.",
		scope: "server",
		inbox: {
			audience: "admins",
			severity: "critical",
			link: "/dashboard/servers",
		},
		legacy: "none",
	},
	{
		key: "upkeep-digest",
		label: "Weekly upkeep",
		group: "servers",
		description: "A weekly summary of disk, updates and memory sizing.",
		scope: "org",
		inbox: { audience: "admins", severity: "info", link: "/dashboard/upkeep" },
		legacy: { column: "serverThreshold" },
	},
	{
		key: "security-baseline-applied",
		label: "Baseline rolled out",
		group: "security",
		description: "The security baseline was applied to your servers.",
		scope: "server",
		inbox: {
			audience: "admins",
			severity: "info",
			link: "/dashboard/settings/security",
		},
		legacy: "all",
	},
	{
		key: "security-baseline-drift",
		label: "Baseline drift",
		group: "security",
		description: "Someone changed SSH, the firewall or fail2ban on a server.",
		scope: "server",
		inbox: {
			audience: "admins",
			severity: "warning",
			link: "/dashboard/settings/security",
		},
		legacy: "all",
	},
	{
		key: "firewall-drift",
		label: "Firewall drift",
		group: "security",
		description: "A server's firewall no longer matches what Dokploy applied.",
		scope: "server",
		inbox: {
			audience: "admins",
			severity: "warning",
			link: "/dashboard/settings/firewall",
		},
		legacy: "none",
	},
	{
		key: "firewall-changed",
		label: "Firewall rules changed",
		group: "security",
		description: "New firewall rules were applied to a server.",
		scope: "server",
		inbox: {
			audience: "admins",
			severity: "info",
			link: "/dashboard/settings/firewall",
		},
		legacy: "none",
	},
	{
		key: "leaked-key",
		label: "Leaked key",
		group: "security",
		description: "A push added a key or token to a repository.",
		scope: "project",
		inbox: {
			audience: "project",
			severity: "critical",
			link: "/dashboard/settings/security",
		},
		legacy: "all",
	},
	{
		key: "workflow-critical",
		label: "Critical workflow finding",
		group: "security",
		description: "A pushed GitHub workflow can be abused to run code.",
		scope: "org",
		inbox: {
			audience: "admins",
			severity: "critical",
			link: "/dashboard/settings/security",
		},
		legacy: "none",
	},
	{
		key: "mesh-policy-rejected",
		label: "Network policy rejected",
		group: "security",
		description: "A policy file pushed to a repository was not applied.",
		scope: "org",
		inbox: {
			audience: "admins",
			severity: "warning",
			link: "/dashboard/settings/secure-network",
		},
		legacy: "all",
	},
	{
		key: "userLogin",
		label: "New sign-in",
		group: "access",
		description: "Someone signed in to your account, with IP and device.",
		scope: "org",
		column: true,
	},
	{
		key: "failed-logins",
		label: "Repeated failed sign-ins",
		group: "access",
		description: "Five wrong passwords in ten minutes for one email or IP.",
		scope: "org",
		inbox: {
			audience: "admins",
			severity: "warning",
			link: "/dashboard/settings/audit-logs",
		},
		legacy: "none",
	},
	{
		key: "member-role-changed",
		label: "Role changed",
		group: "access",
		description: "A member got a new role, including a new admin or owner.",
		scope: "org",
		inbox: {
			audience: "admins",
			severity: "info",
			link: "/dashboard/settings/users",
		},
		legacy: "none",
	},
	{
		key: "two-factor-disabled",
		label: "2FA turned off",
		group: "access",
		description: "A member turned off two-factor authentication.",
		scope: "org",
		inbox: {
			audience: "admins",
			severity: "warning",
			link: "/dashboard/settings/users",
		},
		legacy: "none",
	},
	{
		key: "api-key-created",
		label: "API key created",
		group: "access",
		description: "A member created a new API key.",
		scope: "org",
		inbox: {
			audience: "admins",
			severity: "info",
			link: "/dashboard/settings/agents",
		},
		legacy: "none",
	},
	{
		key: "devops-access-requested",
		label: "DevOps access requested",
		group: "access",
		description:
			"Someone asked for terminals, network, platform or access rights, and is waiting for you.",
		scope: "org",
		legacy: "all",
	},
	{
		key: "devops-access-granted",
		label: "DevOps access granted",
		group: "access",
		description: "Someone got DevOps access, for a while or for good.",
		scope: "org",
		legacy: "all",
	},
	{
		key: "external-access-ending",
		label: "External member access ends soon",
		group: "access",
		description:
			"An external member's end date is three days away, or has passed and they were suspended.",
		scope: "org",
		inbox: {
			audience: "admins",
			severity: "warning",
			link: "/dashboard/settings/users",
		},
		legacy: "all",
	},
	{
		key: "ciFailure",
		label: "CI failed",
		group: "ci",
		description: "A CI run on a Dokploy runner failed.",
		scope: "project",
		inbox: { audience: "project", severity: "warning", link: "/dashboard/ci" },
		column: true,
	},
	{
		key: "ciFailingRepeatedly",
		label: "CI keeps failing",
		group: "ci",
		description: "The same workflow failed several times in a row.",
		scope: "project",
		inbox: { audience: "project", severity: "warning", link: "/dashboard/ci" },
		column: true,
	},
	{
		key: "vault-secret-expiry",
		label: "Secret expiring",
		group: "vault",
		description: "A vault secret is about to expire or has expired.",
		scope: "org",
		inbox: {
			audience: "admins",
			severity: "warning",
			link: "/dashboard/vault",
		},
		legacy: "all",
	},
	{
		key: "vault-secret-rotation",
		label: "Secret due for rotation",
		group: "vault",
		description: "A vault secret is due to be rotated.",
		scope: "org",
		inbox: { audience: "admins", severity: "info", link: "/dashboard/vault" },
		legacy: "all",
	},
	{
		key: "vault-copy-failing",
		label: "Secret provider copy failing",
		group: "vault",
		description:
			"Dokploy could not write secrets or recovery keys to a secret provider such as 1Password, or it works again.",
		scope: "org",
		inbox: {
			audience: "admins",
			severity: "warning",
			link: "/dashboard/vault",
		},
		legacy: "all",
	},
] as const satisfies readonly NotifyEventDefinition[];

export type NotifyEventKey = (typeof NOTIFY_EVENTS)[number]["key"];

/** Events stored as switches on the channel row itself. */
export const COLUMN_EVENT_KEYS = NOTIFY_EVENTS.filter(
	(event) => "column" in event && event.column,
).map((event) => event.key);

/** Events Dokploy's fork sends, stored per channel in abhash_notification_events. */
export const FORK_EVENT_KEYS = NOTIFY_EVENTS.filter(
	(event) => !("column" in event),
).map((event) => event.key);

const BY_KEY = new Map<string, NotifyEventDefinition>(
	NOTIFY_EVENTS.map((event) => [event.key, event]),
);

export const notifyEvent = (key: string): NotifyEventDefinition | undefined =>
	BY_KEY.get(key);

export const isNotifyEventKey = (key: string): key is NotifyEventKey =>
	BY_KEY.has(key);

/** The fork events a channel gets until someone picks them by hand. */
export const legacyForkEvents = (
	channel: Record<string, unknown>,
): NotifyEventKey[] =>
	NOTIFY_EVENTS.filter((event) => {
		if (!("legacy" in event)) return false;
		const legacy = event.legacy as NotifyEventDefinition["legacy"];
		if (legacy === "all") return true;
		if (!legacy || legacy === "none") return false;
		return channel[legacy.column] === true;
	}).map((event) => event.key);
