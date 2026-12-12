import { db } from "@dokploy/server/db";
import { HOST_TARGET } from "@dokploy/server/services/abhash/builds/placement";
import { getCiRepos } from "@dokploy/server/services/abhash/ci/settings";
import { listOrganizationChannels } from "@dokploy/server/services/abhash/notify";
import {
	applyRosenpass,
	auditRepoNow,
	getSecuritySettings,
	hasCritical,
	LEAK_RULES,
	latestAudits,
	listAudits,
	listLeaks,
	pqTlsStatus,
	quantumReadiness,
	rosenpassStatus,
	saveSecuritySettings,
	securitySettingsSchema,
	setLeakStatus,
	setPqTls,
	sharedCiServers,
} from "@dokploy/server/services/abhash/security";
import { getAiSettingsByOrganizationId } from "@dokploy/server/services/ai";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { adminProcedure, createTRPCRouter } from "../../trpc";

const repoName = z
	.string()
	.trim()
	.max(201)
	.regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "Use owner/name");

const asTrpc = (error: unknown) =>
	error instanceof TRPCError
		? error
		: new TRPCError({
				code: "BAD_REQUEST",
				message: error instanceof Error ? error.message : String(error),
			});

const providersOf = async (organizationId: string) => {
	const rows = await db.query.github.findMany({ with: { gitProvider: true } });
	return rows.filter((p) => p.gitProvider.organizationId === organizationId);
};

export const abhashSecurityRouter = createTRPCRouter({
	settings: adminProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const [settings, channels, ai] = await Promise.all([
			getSecuritySettings(organizationId),
			listOrganizationChannels(organizationId),
			getAiSettingsByOrganizationId(organizationId),
		]);
		return {
			settings,
			channels,
			aiProviders: ai
				.filter((a) => a.isEnabled)
				.map((a) => ({ aiId: a.aiId, name: a.name, model: a.model })),
		};
	}),

	saveSettings: adminProcedure
		.input(securitySettingsSchema)
		.mutation(async ({ ctx, input }) => {
			const saved = await saveSecuritySettings(
				ctx.session.activeOrganizationId,
				input,
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "settings",
				resourceName: "security",
				metadata: {
					scanPushes: saved.scanPushes,
					auditWorkflows: saved.auditWorkflows,
					blockRisky: saved.blockRisky,
					aiReview: saved.aiReview,
				},
			});
			return saved;
		}),

	/** Counts for the stat tiles. */
	overview: adminProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const [leaks, audits] = await Promise.all([
			listLeaks(organizationId),
			listAudits(organizationId),
		]);
		const latest = latestAudits(audits);
		return {
			openLeaks: leaks.filter((l) => l.status === "open").length,
			criticalWorkflowFindings: latest.reduce(
				(sum, a) =>
					sum + a.findings.filter((f) => f.severity === "critical").length,
				0,
			),
			reposAudited: new Set(latest.map((a) => a.repo.toLowerCase())).size,
			workflowsAudited: latest.length,
		};
	}),

	leaks: adminProcedure
		.input(
			z
				.object({
					status: z
						.enum(["open", "revoked", "false-positive", "all"])
						.default("all"),
				})
				.default({ status: "all" }),
		)
		.query(async ({ ctx, input }) => {
			const leaks = await listLeaks(ctx.session.activeOrganizationId);
			return input.status === "all"
				? leaks
				: leaks.filter((l) => l.status === input.status);
		}),

	setLeakStatus: adminProcedure
		.input(
			z.object({
				id: z.string().min(1),
				status: z.enum(["open", "revoked", "false-positive"]),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const updated = await setLeakStatus(
				ctx.session.activeOrganizationId,
				input.id,
				input.status,
				ctx.user.id,
			);
			if (!updated)
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Finding not found",
				});
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceName: `leaked key ${updated.repo} ${updated.file}:${updated.line}`,
				metadata: { status: input.status, rule: updated.rule },
			});
			return updated;
		}),

	rules: adminProcedure.query(() =>
		LEAK_RULES.map((r) => ({
			id: r.id,
			name: r.name,
			severity: r.severity,
			example: r.example,
		})),
	),

	/** The newest audit of every workflow file, with the repo's runner settings. */
	workflows: adminProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const latest = latestAudits(await listAudits(organizationId));
		return latest.map((a) => ({ ...a, critical: hasCritical(a.findings) }));
	}),

	/** Repositories that can be audited: connected ones, plus those set up for CI. */
	repos: adminProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const [providers, ciRepos] = await Promise.all([
			providersOf(organizationId),
			getCiRepos(organizationId),
		]);
		return {
			githubIds: providers.map((p) => ({
				githubId: p.githubId,
				name: p.gitProvider.name,
			})),
			ciRepos: ciRepos.map((r) => ({
				repo: r.repo,
				githubId: r.githubId,
				allowForks: r.allowForks,
			})),
		};
	}),

	auditNow: adminProcedure
		.input(z.object({ repo: repoName, githubId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const audits = await auditRepoNow(
				ctx.session.activeOrganizationId,
				input.githubId,
				input.repo,
			).catch((error) => {
				throw asTrpc(error);
			});
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceName: `workflow audit ${input.repo}`,
				metadata: {
					files: audits.length,
					findings: audits.reduce((sum, a) => sum + a.findings.length, 0),
				},
			});
			return audits;
		}),

	runnerIsolation: adminProcedure.query(async ({ ctx }) =>
		sharedCiServers(ctx.session.activeOrganizationId),
	),

	pqTls: adminProcedure.query(async ({ ctx }) =>
		pqTlsStatus(ctx.session.activeOrganizationId),
	),

	setPqTls: adminProcedure
		.input(
			z.object({
				target: z.string().min(1).default(HOST_TARGET),
				on: z.boolean(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const result = await setPqTls(
				ctx.session.activeOrganizationId,
				input.target,
				input.on,
			).catch((error) => {
				throw asTrpc(error);
			});
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceName: `post-quantum https ${result?.name ?? input.target}`,
				metadata: { on: input.on },
			});
			return result;
		}),

	rosenpass: adminProcedure.query(async ({ ctx }) =>
		rosenpassStatus(ctx.session.activeOrganizationId),
	),

	applyRosenpass: adminProcedure
		.input(z.object({ on: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			const result = await applyRosenpass(
				ctx.session.activeOrganizationId,
				input.on,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceName: "mesh rosenpass",
				metadata: { on: input.on, ...result },
			});
			return result;
		}),

	readiness: adminProcedure.query(async ({ ctx }) =>
		quantumReadiness(ctx.session.activeOrganizationId),
	),
});
