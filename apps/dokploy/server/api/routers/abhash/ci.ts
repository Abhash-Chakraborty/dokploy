import { haveGithubRequirements } from "@dokploy/server";
import { db } from "@dokploy/server/db";
import {
	ciDebugState,
	ciRepoSettingsSchema,
	ciSecretMappingSchema,
	ciSettingsSchema,
	ciTargets,
	clearActionsCache,
	clearRepoCache,
	getCiRepos,
	getCiSettings,
	listCiJobs,
	pumpCiQueue,
	releaseKeptJob,
	repoKey,
	saveCiSettings,
	syncRepoSecrets,
	updateCiRepo,
} from "@dokploy/server/services/abhash/ci";
import { missingCiGrants } from "@dokploy/server/services/abhash/github/app-grants";
import {
	installationAccount,
	installationGrants,
} from "@dokploy/server/services/abhash/github/hub";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { adminProcedure, createTRPCRouter } from "../../trpc";

const repoInput = z.object({ repo: ciRepoSettingsSchema.shape.repo });

const providersOf = async (organizationId: string) => {
	const rows = await db.query.github.findMany({ with: { gitProvider: true } });
	return rows.filter(
		(p) =>
			p.gitProvider.organizationId === organizationId &&
			haveGithubRequirements(p),
	);
};

export const abhashCiRouter = createTRPCRouter({
	settings: adminProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const settings = await getCiSettings(organizationId);
		// Every build server is listed so it can be switched on, not only the allowed ones.
		const servers = await ciTargets(organizationId, await listCiJobs());
		return {
			settings,
			servers: servers.map((s) => ({
				id: s.id,
				name: s.name,
				running: s.running,
				diskPercent: s.pressure?.diskPercent ?? null,
				memPercent: s.pressure?.memPercent ?? null,
			})),
		};
	}),

	saveSettings: adminProcedure
		.input(ciSettingsSchema)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			await saveCiSettings(organizationId, input, ctx.user.id);
			await audit(ctx, {
				action: "update",
				resourceType: "settings",
				resourceName: "ci.runners",
				metadata: { enabled: input.enabled, servers: input.servers.length },
			});
			void pumpCiQueue(organizationId);
			return getCiSettings(organizationId);
		}),

	jobs: adminProcedure.query(async ({ ctx }) =>
		(await listCiJobs(ctx.session.activeOrganizationId)).slice(0, 100),
	),

	repos: adminProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const [configured, jobs] = await Promise.all([
			getCiRepos(organizationId),
			listCiJobs(organizationId),
		]);
		const rows = new Map(configured.map((r) => [repoKey(r.repo), r]));
		const lastJob = new Map<string, string>();
		for (const job of jobs) {
			const key = repoKey(job.repo);
			if (!lastJob.has(key)) lastJob.set(key, job.queuedAt);
			if (!rows.has(key))
				rows.set(
					key,
					ciRepoSettingsSchema.parse({
						repo: job.repo,
						githubId: job.githubId,
					}),
				);
		}
		return [...rows.entries()]
			.map(([key, row]) => ({ ...row, lastJobAt: lastJob.get(key) ?? null }))
			.sort((a, b) => a.repo.localeCompare(b.repo));
	}),

	saveRepo: adminProcedure
		.input(
			repoInput.extend({
				githubId: z.string().min(1).nullable().optional(),
				allowForks: z.boolean().optional(),
				noCache: z.boolean().optional(),
				maxConcurrent: ciRepoSettingsSchema.shape.maxConcurrent.optional(),
				timeoutMinutes: ciRepoSettingsSchema.shape.timeoutMinutes.optional(),
				warm: z.boolean().optional(),
				secrets: z.array(ciSecretMappingSchema).max(100).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			if (input.githubId) {
				const providers = await providersOf(organizationId);
				if (!providers.some((p) => p.githubId === input.githubId))
					throw new TRPCError({
						code: "NOT_FOUND",
						message: "That GitHub connection isn't in this organization.",
					});
			}
			if (input.secrets) {
				const names = input.secrets.map((s) => s.name.toUpperCase());
				if (new Set(names).size !== names.length)
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Each Actions secret needs its own name.",
					});
			}
			const { repo, ...patch } = input;
			const saved = await updateCiRepo(
				organizationId,
				repo,
				(current) => ({
					...current,
					...Object.fromEntries(
						Object.entries(patch).filter(([, v]) => v !== undefined),
					),
				}),
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "settings",
				resourceName: `ci.repo:${repo}`,
				metadata: {
					allowForks: input.allowForks,
					noCache: input.noCache,
					maxConcurrent: input.maxConcurrent,
					timeoutMinutes: input.timeoutMinutes,
					warm: input.warm,
					secrets: input.secrets?.map((s) => s.name),
				},
			});
			return saved;
		}),

	removeRepo: adminProcedure
		.input(repoInput)
		.mutation(async ({ ctx, input }) => {
			await updateCiRepo(
				ctx.session.activeOrganizationId,
				input.repo,
				() => null,
				ctx.user.id,
			);
			return true;
		}),

	clearCache: adminProcedure
		.input(repoInput)
		.mutation(async ({ ctx, input }) => {
			const result = await clearRepoCache(
				ctx.session.activeOrganizationId,
				input.repo,
			);
			await audit(ctx, {
				action: "delete",
				resourceType: "docker",
				resourceName: `ci cache ${input.repo}`,
				metadata: result,
			});
			return result;
		}),

	clearActionsCache: adminProcedure.mutation(async ({ ctx }) => {
		const result = await clearActionsCache(ctx.session.activeOrganizationId);
		await audit(ctx, {
			action: "delete",
			resourceType: "docker",
			resourceName: "ci actions cache",
			metadata: result,
		});
		return result;
	}),

	/** Whether a failed job's runner workspace is kept, for the job page. */
	debugState: adminProcedure
		.input(z.object({ jobId: z.string().regex(/^\d{1,20}$/) }))
		.query(({ ctx, input }) =>
			ciDebugState(ctx.session.activeOrganizationId, input.jobId),
		),

	releaseKept: adminProcedure
		.input(z.object({ jobId: z.string().regex(/^\d{1,20}$/) }))
		.mutation(async ({ ctx, input }) => {
			const released = await releaseKeptJob(
				ctx.session.activeOrganizationId,
				input.jobId,
			);
			if (!released)
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "This job's workspace isn't kept anymore.",
				});
			await audit(ctx, {
				action: "delete",
				resourceType: "docker",
				resourceName: `ci kept job ${input.jobId}`,
			});
			return true;
		}),

	syncSecrets: adminProcedure
		.input(repoInput)
		.mutation(async ({ ctx, input }) => {
			const result = await syncRepoSecrets(
				ctx.session.activeOrganizationId,
				input.repo,
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "secret",
				resourceName: `actions secrets ${input.repo}`,
				metadata: { synced: result.synced, failed: result.failed.length },
			});
			return result;
		}),

	/** Which CI grants each GitHub App installation still has to approve. */
	grants: adminProcedure.query(async ({ ctx }) => {
		const providers = await providersOf(ctx.session.activeOrganizationId);
		return Promise.all(
			providers.map(async (p) => {
				try {
					const [account, granted] = await Promise.all([
						installationAccount(p),
						installationGrants(p),
					]);
					return {
						githubId: p.githubId,
						name: account.login,
						appUrl: p.githubAppName,
						installationId: p.githubInstallationId,
						missing: missingCiGrants(granted),
						error: null,
					};
				} catch (error) {
					return {
						githubId: p.githubId,
						name: p.gitProvider.name,
						appUrl: p.githubAppName,
						installationId: p.githubInstallationId,
						missing: null,
						error:
							error instanceof Error
								? error.message
								: "GitHub didn't answer for this connection.",
					};
				}
			}),
		);
	}),
});
