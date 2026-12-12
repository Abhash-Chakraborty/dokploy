import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "../../../db";
import { auditLog } from "../../../db/schema";
import { getSetting, setSetting } from "../flags";

export const ASSISTANT_MODES = ["ask", "propose", "act"] as const;
export type AssistantMode = (typeof ASSISTANT_MODES)[number];

export const ASSISTANT_ROLES = ["owner", "admin", "member"] as const;

/** Off hides the assistant, read-only keeps it to Ask, full allows every mode. */
export const ASSISTANT_LEVELS = ["off", "read", "full"] as const;
export type AssistantLevel = (typeof ASSISTANT_LEVELS)[number];

export const ASSISTANT_TOOL_GROUPS = [
	"deploy",
	"env",
	"domains",
	"servers",
	"backups",
	"ci",
	"security",
	"ui",
] as const;
export type AssistantToolGroup = (typeof ASSISTANT_TOOL_GROUPS)[number];

const GROUP_PATTERNS: [AssistantToolGroup, RegExp][] = [
	["ui", /^ui_/],
	["ci", /(^ci_|_ci_|_ci$|^list_repositories$)/],
	["env", /(environment|secret)/],
	["domains", /domain/],
	["security", /(leaked_keys|workflow_findings|audit_workflows)/],
	["backups", /(backup|recover|restore)/],
	["deploy", /(deploy|rollback)/],
	[
		"servers",
		/(server|fleet|host_|container|prune|mesh|import|switch_over|move_all|firewall|playbook)/,
	],
];

/**
 * The group a tool belongs to, or null for the basics (projects, services,
 * logs, jobs) that every allowed person keeps.
 */
export const toolGroup = (name: string): AssistantToolGroup | null =>
	GROUP_PATTERNS.find(([, pattern]) => pattern.test(name))?.[0] ?? null;

/** No policy can raise the step limit past this, whatever an admin saves. */
export const MAX_ASSISTANT_STEPS = 12;

export interface AssistantCaps {
	messages: number | null;
	actions: number | null;
	tokens: number | null;
}

export interface AssistantPolicy {
	enabled: boolean;
	/** When false, only the roles and people listed below may use it. */
	everyone: boolean;
	roles: string[];
	userIds: string[];
	modes: AssistantMode[];
	disabledTools: string[];
	approveAllWrites: boolean;
	approveTools: string[];
	caps: AssistantCaps;
	maxSteps: number;
	/** Per role and per person; a person's own level wins over their role's. */
	levels: {
		roles: Record<string, AssistantLevel>;
		users: Record<string, AssistantLevel>;
	};
	groups: AssistantToolGroup[];
}

export const DEFAULT_ASSISTANT_POLICY: AssistantPolicy = {
	enabled: true,
	everyone: true,
	roles: [...ASSISTANT_ROLES],
	userIds: [],
	modes: [...ASSISTANT_MODES],
	disabledTools: [],
	approveAllWrites: false,
	approveTools: [],
	caps: { messages: 200, actions: 50, tokens: null },
	maxSteps: 8,
	levels: { roles: {}, users: {} },
	groups: [...ASSISTANT_TOOL_GROUPS],
};

const policyKey = (organizationId: string) =>
	`assistant.policy.${organizationId}`;
const modeKey = (organizationId: string, userId: string) =>
	`assistant.mode.${organizationId}.${userId}`;

const cap = (value: unknown) =>
	typeof value === "number" && Number.isFinite(value) && value >= 0
		? Math.floor(value)
		: null;

const levelMap = (value: unknown): Record<string, AssistantLevel> => {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return Object.fromEntries(
		Object.entries(value).filter((entry): entry is [string, AssistantLevel] =>
			(ASSISTANT_LEVELS as readonly unknown[]).includes(entry[1]),
		),
	);
};

const strings = (value: unknown, fallback: string[]) =>
	Array.isArray(value)
		? [...new Set(value.filter((v): v is string => typeof v === "string"))]
		: fallback;

/**
 * Stored policies are JSON an older or newer build may have written, so
 * every field is checked and anything unusable falls back to the default.
 */
export const normalizeAssistantPolicy = (
	raw: Partial<AssistantPolicy> | null | undefined,
): AssistantPolicy => {
	const base = DEFAULT_ASSISTANT_POLICY;
	if (!raw || typeof raw !== "object") return { ...base };
	const modes = strings(raw.modes, base.modes).filter(
		(mode): mode is AssistantMode =>
			(ASSISTANT_MODES as readonly string[]).includes(mode),
	);
	const caps = (raw.caps ?? {}) as Partial<AssistantCaps>;
	const steps = Number(raw.maxSteps);
	return {
		enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
		everyone: typeof raw.everyone === "boolean" ? raw.everyone : base.everyone,
		roles: strings(raw.roles, base.roles),
		userIds: strings(raw.userIds, base.userIds),
		modes: ASSISTANT_MODES.filter((mode) => modes.includes(mode)),
		disabledTools: strings(raw.disabledTools, base.disabledTools),
		approveAllWrites:
			typeof raw.approveAllWrites === "boolean"
				? raw.approveAllWrites
				: base.approveAllWrites,
		approveTools: strings(raw.approveTools, base.approveTools),
		caps: {
			messages: "messages" in caps ? cap(caps.messages) : base.caps.messages,
			actions: "actions" in caps ? cap(caps.actions) : base.caps.actions,
			tokens: "tokens" in caps ? cap(caps.tokens) : base.caps.tokens,
		},
		maxSteps: Number.isFinite(steps)
			? Math.min(MAX_ASSISTANT_STEPS, Math.max(1, Math.floor(steps)))
			: base.maxSteps,
		levels: {
			roles: levelMap(raw.levels?.roles),
			users: levelMap(raw.levels?.users),
		},
		groups: ASSISTANT_TOOL_GROUPS.filter((group) =>
			strings(raw.groups, base.groups).includes(group),
		),
	};
};

export const getAssistantPolicy = async (organizationId: string) =>
	normalizeAssistantPolicy(
		await getSetting<Partial<AssistantPolicy> | null>(
			policyKey(organizationId),
			null,
		),
	);

export const saveAssistantPolicy = async (
	organizationId: string,
	policy: Partial<AssistantPolicy>,
	updatedBy: string,
) => {
	const value = normalizeAssistantPolicy(policy);
	await setSetting(policyKey(organizationId), value, updatedBy);
	return value;
};

export type AssistantDenial = {
	code: "FORBIDDEN" | "TOO_MANY_REQUESTS";
	message: string;
};

/**
 * How much of the assistant this person gets. Their own level wins over
 * their role's; with neither set, the older everyone/roles/people lists decide
 * between full and off.
 */
export const accessLevel = (
	policy: AssistantPolicy,
	person: { userId: string; role: string },
): AssistantLevel => {
	if (!policy.enabled) return "off";
	const own = policy.levels.users[person.userId];
	if (own) return own;
	const byRole = policy.levels.roles[person.role];
	if (byRole) return byRole;
	return policy.everyone ||
		policy.roles.includes(person.role) ||
		policy.userIds.includes(person.userId)
		? "full"
		: "off";
};

/** The modes a level leaves: read-only people only get Ask. */
export const modesFor = (
	policy: AssistantPolicy,
	level: AssistantLevel,
): AssistantMode[] =>
	level === "off" ? [] : level === "read" ? ["ask"] : policy.modes;

/** Whether this person may open the assistant at all. */
export const accessDenial = (
	policy: AssistantPolicy,
	person: { userId: string; role: string },
): AssistantDenial | null => {
	if (!policy.enabled) {
		return {
			code: "FORBIDDEN",
			message: "The assistant is turned off for this organization.",
		};
	}
	if (accessLevel(policy, person) === "off") {
		return {
			code: "FORBIDDEN",
			message: "Your organization hasn't given you access to the assistant.",
		};
	}
	if (policy.modes.length === 0) {
		return {
			code: "FORBIDDEN",
			message: "No assistant mode is allowed in this organization.",
		};
	}
	return null;
};

export const modeDenial = (
	policy: AssistantPolicy,
	mode: AssistantMode,
): AssistantDenial | null =>
	policy.modes.includes(mode)
		? null
		: {
				code: "FORBIDDEN",
				message: `${mode[0]?.toUpperCase()}${mode.slice(1)} mode isn't allowed in this organization.`,
			};

export const toolAllowed = (policy: AssistantPolicy, tool: string) => {
	if (policy.disabledTools.includes(tool)) return false;
	const group = toolGroup(tool);
	return group === null || policy.groups.includes(group);
};

/** The most cautious mode the policy allows, for anyone who hasn't chosen. */
export const fallbackMode = (policy: AssistantPolicy): AssistantMode =>
	policy.modes[0] ?? "ask";

export const getAssistantMode = async (
	organizationId: string,
	userId: string,
	policy: AssistantPolicy,
): Promise<AssistantMode> => {
	const saved = await getSetting<AssistantMode | null>(
		modeKey(organizationId, userId),
		null,
	);
	return saved && policy.modes.includes(saved) ? saved : fallbackMode(policy);
};

export const setAssistantMode = (
	organizationId: string,
	userId: string,
	mode: AssistantMode,
) => setSetting(modeKey(organizationId, userId), mode, userId);

export interface AssistantUsage {
	messages: number;
	actions: number;
	tokens: number;
}

/** Audit metadata markers; the daily counts are read back from the audit log. */
export const ASSISTANT_MESSAGE = "assistant.message";
export const ASSISTANT_ACTION = "assistant.action";

export const startOfUtcDay = (now = new Date()) =>
	new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/**
 * Today's use, counted from the audit log rather than a separate counter so
 * the caps and the audit trail can never disagree.
 */
export const getAssistantUsage = async (
	organizationId: string,
	userId: string,
	now = new Date(),
): Promise<AssistantUsage> => {
	const messageMarker = `%"kind":"${ASSISTANT_MESSAGE}"%`;
	const actionMarker = `%"kind":"${ASSISTANT_ACTION}"%`;
	const [row] = await db
		.select({
			messages: sql<number>`count(*) filter (where ${auditLog.metadata} like ${messageMarker})`,
			actions: sql<number>`count(*) filter (where ${auditLog.metadata} like ${actionMarker} and ${auditLog.metadata} like '%"ran":true%')`,
			tokens: sql<number>`coalesce(sum(case when ${auditLog.metadata} like ${messageMarker} then coalesce((${auditLog.metadata}::jsonb->>'tokens')::bigint, 0) else 0 end), 0)`,
		})
		.from(auditLog)
		.where(
			and(
				eq(auditLog.organizationId, organizationId),
				eq(auditLog.userId, userId),
				eq(auditLog.resourceType, "ai"),
				gte(auditLog.createdAt, startOfUtcDay(now)),
			),
		);
	return {
		messages: Number(row?.messages ?? 0),
		actions: Number(row?.actions ?? 0),
		tokens: Number(row?.tokens ?? 0),
	};
};

const reached = (what: string, limit: number): AssistantDenial => ({
	code: "TOO_MANY_REQUESTS",
	message: `Daily cap reached: you've used all ${limit.toLocaleString("en")} ${what} for today. It resets at midnight UTC.`,
});

/** Checked before a message is answered: messages and tokens. */
export const messageCapDenial = (
	caps: AssistantCaps,
	usage: AssistantUsage,
): AssistantDenial | null => {
	if (caps.messages !== null && usage.messages >= caps.messages) {
		return reached("assistant messages", caps.messages);
	}
	if (caps.tokens !== null && usage.tokens >= caps.tokens) {
		return reached("assistant tokens", caps.tokens);
	}
	return null;
};

/** Checked before each action runs, so a long reply can't overshoot. */
export const actionCapDenial = (
	caps: AssistantCaps,
	actionsSoFar: number,
): AssistantDenial | null =>
	caps.actions !== null && actionsSoFar >= caps.actions
		? reached("assistant actions", caps.actions)
		: null;
