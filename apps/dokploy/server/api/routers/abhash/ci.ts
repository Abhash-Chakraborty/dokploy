import { haveGithubRequirements } from "@dokploy/server";
import { db } from "@dokploy/server/db";
import { github, server } from "@dokploy/server/db/schema";
import {
	ciCacheReports,
	ciDebugState,
	ciLogUsage,
	ciPollStatus,
	ciRepoSettingsSchema,
	ciSecretMappingSchema,
	ciSettingsSchema,
	ciTargets,
	clearActionsCache,
	clearRepoCache,
	getCiInsightSettings,
	getCiRepos,
	getCiSettings,
	listCiJobs,
	MissingGrantsError,
	macPrepareScript,
	moveWorkflowJobs,
	projectRepos,
	pumpCiQueue,
	releaseKeptJob,
	repoKey,
	saveCiSettings,
	scanWorkflows,
	syncRepoSecrets,
	updateCiRepo,
} from "@dokploy/server/services/abhash/ci";
import {
	ciDeployRuleSchema,
	findCiDeployRule,
	findCiDeployService,
	getCiDeployRules,
	updateCiDeployRule,
} from "@dokploy/server/services/abhash/ci/deploy-on-ci";
import {
	appSettingsLinks,
	MOVE_GRANTS,
	missingCiGrants,
	missingMoveGrants,
} from "@dokploy/server/services/abhash/github/app-grants";
import {
	appOwner,
	installationAccount,
	installationClient,
	installationGrants,
} from "@dokploy/server/services/abhash/github/hub";
import { execAsyncRemote } from "@dokploy/server/utils/process/execAsync";
import { TRPCError } from "@trpc/server";
import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { adminProcedure, createTRPCRouter } from "../../trpc";

const repoInput = z.object({ repo: ciRepoSettingsSchema.shape.repo });

const serviceRef = z.object({
	serviceType: z.enum(["application", "compose"]),
	serviceId: z.string().min(1).max(64),
});

/** The service, if it belongs to this organization. */
const ownService = async (
	organizationId: string,
	ref: z.infer<typeof serviceRef>,
) => {
	const service = await findCiDeployService(ref.serviceType, ref.serviceId);
	if (!service || service.organizationId !== organizationId)
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "That service isn't in this organization.",
		});
	return service;
};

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
		const servers = await ciTargets(
			organizationId,
			await listCiJobs(),
			settings.macServers,
		);
		const sshServers = await db.query.server.findMany({
			where: and(
				eq(server.organizationId, organizationId),
				isNotNull(server.sshKeyId),
			),
			columns: { serverId: true, name: true },
		});
		const insight = await getCiInsightSettings(organizationId);
		const reports = ciCacheReports();
		return {
			settings,
			poll: ciPollStatus(organizationId),
			// What CI keeps on disk: job logs here, caches on each server.
			storage: {
				logs: {
					...(await ciLogUsage(organizationId)),
					days: insight.logDays,
					maxGb: insight.logMaxGb,
				},
				caches: settings.servers.map((id) => {
					const report = reports.get(id);
					return {
						serverId: id,
						at: report?.at ?? null,
						caches: report?.caches ?? [],
					};
				}),
			},
			servers: servers
				.filter((s) => !settings.macServers.includes(s.id))
				.map((s) => ({
					id: s.id,
					name: s.name,
					running: s.running,
					diskPercent: s.pressure?.diskPercent ?? null,
					memPercent: s.pressure?.memPercent ?? null,
					kvm: !!s.shape?.kvm && s.shape.arch === "x64",
					runtimes: s.shape?.runtimes ?? null,
				})),
			macs: settings.macServers.map((id) => {
				const target = servers.find((s) => s.id === id);
				return {
					id,
					name:
						target?.name ??
						sshServers.find((s) => s.serverId === id)?.name ??
						"Removed server",
					running: target?.running ?? 0,
					isMac: target?.shape ? target.shape.os === "darwin" : null,
					arch: target?.shape?.arch ?? null,
				};
			}),
			// Any server with an SSH key can be added as a Mac.
			macChoices: sshServers
				.filter((s) => !settings.macServers.includes(s.serverId))
				.map((s) => ({ id: s.serverId, name: s.name })),
		};
	}),

	/** Installs the GitHub runner on a Mac, so its first job starts quickly. */
	prepareMac: adminProcedure
		.input(z.object({ serverId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const row = await db.query.server.findFirst({
				where: and(
					eq(server.serverId, input.serverId),
					eq(server.organizationId, ctx.session.activeOrganizationId),
				),
				columns: { serverId: true },
			});
			if (!row)
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "That server isn't in this organization.",
				});
			try {
				await execAsyncRemote(row.serverId, macPrepareScript());
				return { ready: true as const };
			} catch (error) {
				const stderr = (error as { stderr?: string }).stderr?.trim();
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						stderr?.split("\n").pop() ||
						(error instanceof Error ? error.message : "The Mac didn't answer"),
				});
			}
		}),

	/** Every workflow job the GitHub Apps can see, and whether it can move to Dokploy. */
	workflows: adminProcedure
		.input(
			z
				.object({
					projectId: z.string().min(1).optional(),
					fresh: z.boolean().optional(),
				})
				.optional(),
		)
		.query(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const repos = input?.projectId
				? await projectRepos(organizationId, input.projectId)
				: undefined;
			if (repos && repos.length === 0) return [];
			return scanWorkflows(organizationId, { repos, fresh: input?.fresh });
		}),

	moveWorkflows: adminProcedure
		.input(
			z.object({
				githubId: z.string().min(1),
				repo: ciRepoSettingsSchema.shape.repo,
				jobs: z
					.array(
						z.object({
							path: z.string().regex(/^\.github\/workflows\/[^/]+\.ya?ml$/i),
							jobId: z.string().min(1).max(100),
						}),
					)
					.min(1)
					.max(200),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			try {
				const result = await moveWorkflowJobs(
					ctx.session.activeOrganizationId,
					input,
				);
				await audit(ctx, {
					action: "create",
					resourceType: "settings",
					resourceName: `ci.move ${input.repo}`,
					metadata: { pullRequest: result.number, jobs: result.moved },
				});
				return result;
			} catch (error) {
				if (error instanceof MissingGrantsError) {
					const labels = error.missing.map(
						(p) => MOVE_GRANTS.find((g) => g.permission === p)?.label ?? p,
					);
					throw new TRPCError({
						code: "PRECONDITION_FAILED",
						message: `The GitHub App needs read and write access to ${labels.join(", ")}. Add it on the app's permission page, approve it on the installation, then try again.`,
					});
				}
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						error instanceof Error ? error.message : "GitHub didn't answer",
				});
			}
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
					const [account, granted, owner] = await Promise.all([
						installationAccount(p),
						installationGrants(p),
						appOwner(p),
					]);
					return {
						githubId: p.githubId,
						name: account.login,
						appUrl: p.githubAppName,
						installationId: p.githubInstallationId,
						missing: missingCiGrants(granted),
						missingMove: missingMoveGrants(granted),
						links: appSettingsLinks({
							githubUrl: p.githubUrl,
							appUrl: p.githubAppName,
							appOwner: owner,
							installation: {
								login: account.login,
								type: account.type,
								id: p.githubInstallationId,
							},
						}),
						error: null,
					};
				} catch (error) {
					return {
						githubId: p.githubId,
						name: p.gitProvider.name,
						appUrl: p.githubAppName,
						installationId: p.githubInstallationId,
						missing: null,
						missingMove: null,
						links: null,
						error:
							error instanceof Error
								? error.message
								: "GitHub didn't answer for this connection.",
					};
				}
			}),
		);
	}),
	/** The "deploy when CI passes" rule of a service, with the workflows it can follow. */
	deployRule: adminProcedure.input(serviceRef).query(async ({ ctx, input }) => {
		const service = await ownService(ctx.session.activeOrganizationId, input);
		const rule = await findCiDeployRule(
			ctx.session.activeOrganizationId,
			input.serviceType,
			input.serviceId,
		);
		let workflows: { name: string; file: string }[] = [];
		if (
			service.sourceType === "github" &&
			service.githubId &&
			service.owner &&
			service.repository
		) {
			const provider = await db.query.github.findFirst({
				where: eq(github.githubId, service.githubId),
				with: { gitProvider: true },
			});
			if (provider)
				workflows = await installationClient(provider)
					.request("GET /repos/{owner}/{repo}/actions/workflows", {
						owner: service.owner,
						repo: service.repository,
						per_page: 100,
					})
					.then(
						({ data }) =>
							(
								data as {
									workflows?: { name: string; path: string; state: string }[];
								}
							).workflows
								?.filter((w) => w.state === "active")
								.map((w) => ({
									name: w.name,
									file: w.path.split("/").pop() ?? w.path,
								})) ?? [],
					)
					.catch(() => []);
		}
		return {
			rule,
			github:
				service.sourceType === "github" && service.repository
					? {
							repo: `${service.owner}/${service.repository}`,
							branch: service.branch,
						}
					: null,
			workflows,
		};
	}),

	/** Turns "deploy when CI passes" on or changes it; agents use this too. */
	saveDeployRule: adminProcedure
		.input(
			serviceRef.extend({
				enabled: z.boolean().default(true),
				workflow: ciDeployRuleSchema.shape.workflow,
				branch: ciDeployRuleSchema.shape.branch,
				envVar: ciDeployRuleSchema.shape.envVar,
				shaLength: ciDeployRuleSchema.shape.shaLength,
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const service = await ownService(organizationId, input);
			if (service.sourceType !== "github" || !service.repository)
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						"Only services built from a GitHub repository can follow CI.",
				});
			const saved = await updateCiDeployRule(
				organizationId,
				input.serviceType,
				input.serviceId,
				(current) => {
					const changed =
						!current ||
						current.workflow !== input.workflow ||
						current.branch !== input.branch;
					return ciDeployRuleSchema.parse({
						...(current ?? {}),
						...input,
						// A new workflow or branch starts from its newest green run.
						...(changed ? { lastRunId: null, lastRunAt: null } : {}),
						lastError: null,
					});
				},
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: input.serviceType,
				resourceId: input.serviceId,
				resourceName: `${service.name}: deploy when ${input.workflow} passes on ${input.branch}`,
			});
			return saved;
		}),

	removeDeployRule: adminProcedure
		.input(serviceRef)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const service = await ownService(organizationId, input);
			await updateCiDeployRule(
				organizationId,
				input.serviceType,
				input.serviceId,
				() => null,
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: input.serviceType,
				resourceId: input.serviceId,
				resourceName: `${service.name}: stopped deploying from CI`,
			});
			return true;
		}),

	/** Every "deploy when CI passes" rule of the organization. */
	deployRules: adminProcedure.query(({ ctx }) =>
		getCiDeployRules(ctx.session.activeOrganizationId),
	),
});
