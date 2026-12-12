import { z } from "zod";
import { getSetting, setSetting } from "../flags";
import type { Severity } from "./scanner";
import type { WorkflowFinding } from "./workflow-audit";

export const securitySettingsSchema = z.object({
	/** Check every push to a connected repository for added keys. */
	scanPushes: z.boolean().default(true),
	auditWorkflows: z.boolean().default(true),
	/** Don't start a Dokploy runner for a workflow with a critical finding. */
	blockRisky: z.boolean().default(false),
	aiReview: z.boolean().default(false),
	/** AI provider for the review; the first enabled one when null. */
	aiId: z.string().nullable().default(null),
	/** Channels for leaked-key alerts; empty means every channel. */
	notificationIds: z.array(z.string()).max(100).default([]),
});

export type SecuritySettings = z.infer<typeof securitySettingsSchema>;

export type LeakStatus = "open" | "revoked" | "false-positive";

export type LeakFinding = {
	id: string;
	organizationId: string;
	repo: string;
	commit: string;
	file: string;
	line: number;
	rule: string;
	ruleName: string;
	severity: Severity;
	preview: string;
	fingerprint: string;
	url: string | null;
	status: LeakStatus;
	firstSeenAt: string;
	lastSeenAt: string;
	seenCount: number;
	resolvedBy: string | null;
	resolvedAt: string | null;
};

export type AiReviewFinding = {
	severity: Severity;
	title: string;
	explanation: string;
	lines: number[];
};

export type WorkflowAudit = {
	repo: string;
	sha: string;
	path: string;
	findings: WorkflowFinding[];
	auditedAt: string;
	ai?: {
		findings: AiReviewFinding[];
		model: string;
		reviewedAt: string;
		error?: string | null;
	} | null;
};

const settingsKey = (organizationId: string) =>
	`security.settings:${organizationId}`;
const leaksKey = (organizationId: string) => `security.leaks:${organizationId}`;
const auditsKey = (organizationId: string) =>
	`security.audits:${organizationId}`;

const KEEP_LEAKS = 1000;
/** Audits kept per repository: enough for recent queued jobs to find theirs. */
const KEEP_SHAS = 20;

export const getSecuritySettings = async (
	organizationId: string,
): Promise<SecuritySettings> => {
	const stored = await getSetting<unknown>(settingsKey(organizationId), {});
	const parsed = securitySettingsSchema.safeParse(stored ?? {});
	return parsed.success ? parsed.data : securitySettingsSchema.parse({});
};

export const saveSecuritySettings = async (
	organizationId: string,
	value: SecuritySettings,
	updatedBy?: string,
): Promise<SecuritySettings> => {
	const parsed = securitySettingsSchema.parse(value);
	await setSetting(settingsKey(organizationId), parsed, updatedBy);
	return parsed;
};

const shared = globalThis as unknown as {
	__abhashSecurityWrite?: Promise<unknown>;
};

const serial = <T>(task: () => Promise<T>): Promise<T> => {
	const next = (shared.__abhashSecurityWrite ?? Promise.resolve()).then(task);
	shared.__abhashSecurityWrite = next.catch(() => {});
	return next;
};

export const listLeaks = async (
	organizationId: string,
): Promise<LeakFinding[]> => {
	const stored = await getSetting<LeakFinding[]>(leaksKey(organizationId), []);
	return Array.isArray(stored) ? stored : [];
};

/** Adds new findings, or bumps the ones already known by fingerprint. Returns the new ones. */
export const recordLeaks = (
	organizationId: string,
	found: Array<
		Omit<
			LeakFinding,
			| "id"
			| "status"
			| "firstSeenAt"
			| "lastSeenAt"
			| "seenCount"
			| "resolvedBy"
			| "resolvedAt"
			| "organizationId"
		>
	>,
): Promise<LeakFinding[]> =>
	serial(async () => {
		const now = new Date().toISOString();
		const current = await listLeaks(organizationId);
		const byPrint = new Map(current.map((f) => [f.fingerprint, f]));
		const added: LeakFinding[] = [];
		for (const hit of found) {
			const known = byPrint.get(hit.fingerprint);
			if (known) {
				known.lastSeenAt = now;
				known.seenCount += 1;
				continue;
			}
			const finding: LeakFinding = {
				...hit,
				id: hit.fingerprint,
				organizationId,
				status: "open",
				firstSeenAt: now,
				lastSeenAt: now,
				seenCount: 1,
				resolvedBy: null,
				resolvedAt: null,
			};
			byPrint.set(hit.fingerprint, finding);
			added.push(finding);
		}
		if (found.length > 0) {
			const kept = [...byPrint.values()]
				.sort((a, b) => b.firstSeenAt.localeCompare(a.firstSeenAt))
				.slice(0, KEEP_LEAKS);
			await setSetting(leaksKey(organizationId), kept);
		}
		return added;
	});

export const setLeakStatus = (
	organizationId: string,
	id: string,
	status: LeakStatus,
	by: string,
): Promise<LeakFinding | null> =>
	serial(async () => {
		const current = await listLeaks(organizationId);
		const found = current.find((f) => f.id === id);
		if (!found) return null;
		found.status = status;
		found.resolvedBy = status === "open" ? null : by;
		found.resolvedAt = status === "open" ? null : new Date().toISOString();
		await setSetting(leaksKey(organizationId), current);
		return found;
	});

type AuditStore = Record<string, WorkflowAudit[]>;

const readAudits = async (organizationId: string): Promise<AuditStore> => {
	const stored = await getSetting<AuditStore>(auditsKey(organizationId), {});
	return stored && typeof stored === "object" && !Array.isArray(stored)
		? stored
		: {};
};

const repoKey = (repo: string) => repo.trim().toLowerCase();

export const listAudits = async (
	organizationId: string,
): Promise<WorkflowAudit[]> =>
	Object.values(await readAudits(organizationId)).flat();

export const findAudit = async (
	organizationId: string,
	repo: string,
	sha: string,
	path: string,
): Promise<WorkflowAudit | null> =>
	(await readAudits(organizationId))[repoKey(repo)]?.find(
		(a) => a.sha === sha && a.path === path,
	) ?? null;

/** The newest audit of each workflow file in a repository. */
export const latestAudits = (audits: WorkflowAudit[]): WorkflowAudit[] => {
	const newest = new Map<string, WorkflowAudit>();
	for (const audit of audits) {
		const key = `${repoKey(audit.repo)}|${audit.path}`;
		const seen = newest.get(key);
		if (!seen || seen.auditedAt < audit.auditedAt) newest.set(key, audit);
	}
	return [...newest.values()].sort((a, b) =>
		b.auditedAt.localeCompare(a.auditedAt),
	);
};

export const saveAudits = (
	organizationId: string,
	repo: string,
	audits: WorkflowAudit[],
): Promise<void> =>
	serial(async () => {
		const store = await readAudits(organizationId);
		const key = repoKey(repo);
		const others = (store[key] ?? []).filter(
			(a) => !audits.some((n) => n.sha === a.sha && n.path === a.path),
		);
		const merged = [...audits, ...others];
		const shas = [
			...new Set(
				merged
					.sort((a, b) => b.auditedAt.localeCompare(a.auditedAt))
					.map((a) => a.sha),
			),
		].slice(0, KEEP_SHAS);
		// Older SHAs go, but the newest audit of every file stays so the list never loses a file.
		const keep = new Set(latestAudits(merged));
		store[key] = merged.filter((a) => shas.includes(a.sha) || keep.has(a));
		await setSetting(auditsKey(organizationId), store);
	});

export const patchAudit = (
	organizationId: string,
	repo: string,
	sha: string,
	path: string,
	patch: Partial<WorkflowAudit>,
): Promise<void> =>
	serial(async () => {
		const store = await readAudits(organizationId);
		const list = store[repoKey(repo)] ?? [];
		const index = list.findIndex((a) => a.sha === sha && a.path === path);
		const current = list[index];
		if (!current) return;
		list[index] = { ...current, ...patch };
		await setSetting(auditsKey(organizationId), store);
	});
