import { db } from "@dokploy/server/db";
import type { FreezeWindow } from "@dokploy/server/db/schema";
import { abhashApproval, applications } from "@dokploy/server/db/schema";
import {
	activeFreeze,
	freezeWindowProblem,
} from "@dokploy/server/services/abhash/deploys/freeze";
import {
	type DeployServiceType,
	findDeployService,
	getDeployGuards,
	getServiceDeploySetting,
	listHeldDeploys,
	saveDeployGuards,
	saveServiceDeploySetting,
	takeHeldDeploy,
} from "@dokploy/server/services/abhash/deploys/guards";
import {
	checkPromote,
	inspectPromoteSource,
} from "@dokploy/server/services/abhash/deploys/promote";
import {
	promoteMatchScore,
	promoteRefusal,
	promoteTitle,
} from "@dokploy/server/services/abhash/deploys/promote-rules";
import { findApplicationById } from "@dokploy/server/services/application";
import {
	checkEnvironmentAccess,
	checkServicePermissionAndAccess,
	findMemberByUserId,
} from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import {
	DEPLOY_APPROVAL_OPERATION,
	requesterFrom,
} from "@/server/queues/deploy-pipeline";
import type { DeploymentJob } from "@/server/queues/queue-types";
import { describeQueue } from "@/server/queues/queue-view";
import { myQueue } from "@/server/queues/queueSetup";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
} from "../../trpc";

const serviceType = z.enum(["application", "compose"]);
const serviceInput = z.object({ serviceType, serviceId: z.string().min(1) });

const time = z.string().regex(/^\d{1,2}:\d{2}$/, "Times look like 18:00");
const day = z.number().int().min(0).max(6);
const freezeWindow = z.discriminatedUnion("kind", [
	z.object({
		id: z.string().min(1),
		kind: z.literal("weekly"),
		startDay: day,
		startTime: time,
		endDay: day,
		endTime: time,
		timeZone: z.string().min(1),
		reason: z.string().max(200),
	}),
	z.object({
		id: z.string().min(1),
		kind: z.literal("once"),
		startsAt: z.string().min(1),
		endsAt: z.string().min(1),
		reason: z.string().max(200),
	}),
]);

type Ctx = {
	user: { id: string; email: string; role: string };
	session: { activeOrganizationId: string; userId: string };
};

const loadService = async (
	ctx: Ctx,
	type: DeployServiceType,
	id: string,
	permission: "read" | "create",
) => {
	await checkServicePermissionAndAccess(ctx as never, id, {
		deployment: [permission],
	});
	const service = await findDeployService(type, id);
	if (!service || service.organizationId !== ctx.session.activeOrganizationId) {
		throw new TRPCError({ code: "NOT_FOUND", message: "Service not found" });
	}
	return service;
};

const visibleServices = async (ctx: Ctx) =>
	ctx.user.role === "owner" || ctx.user.role === "admin"
		? null
		: (await findMemberByUserId(ctx.user.id, ctx.session.activeOrganizationId))
				.accessedServices;

const deployJobFor = (
	service: Awaited<ReturnType<typeof findDeployService>> & {},
	serverId: string | null,
	fields: Partial<DeploymentJob> & { titleLog: string },
): DeploymentJob =>
	service.serviceType === "application"
		? ({
				applicationId: service.serviceId,
				applicationType: "application",
				type: "deploy",
				descriptionLog: "",
				server: !!serverId,
				serverId: serverId ?? undefined,
				...fields,
			} as DeploymentJob)
		: ({
				composeId: service.serviceId,
				applicationType: "compose",
				type: "deploy",
				descriptionLog: "",
				server: !!serverId,
				serverId: serverId ?? undefined,
				...fields,
			} as DeploymentJob);

const serverIdOf = async (type: DeployServiceType, id: string) => {
	if (type === "application") {
		return (await findApplicationById(id)).serverId;
	}
	const row = await db.query.compose.findFirst({
		where: (c, { eq: equals }) => equals(c.composeId, id),
		columns: { serverId: true },
	});
	return row?.serverId ?? null;
};

export const abhashDeploysRouter = createTRPCRouter({
	/** The whole deploy queue this person can see, with places in line. */
	queue: protectedProcedure.query(async ({ ctx }) => {
		const visible = await visibleServices(ctx);
		const entries = await describeQueue(await myQueue.getJobs());
		const rows = [];
		for (const entry of entries) {
			if (visible && !visible.includes(entry.serviceId)) continue;
			const service =
				entry.serviceType === "application-preview"
					? await findDeployService("application", entry.serviceId)
					: await findDeployService(entry.serviceType, entry.serviceId);
			if (service?.organizationId !== ctx.session.activeOrganizationId) {
				continue;
			}
			rows.push({
				...entry,
				serviceName: service.name,
				environmentName: service.environmentName,
			});
		}
		return rows;
	}),

	/** Where this service's newest deploy stands in the queue. */
	serviceQueue: protectedProcedure
		.input(serviceInput)
		.query(async ({ ctx, input }) => {
			await loadService(ctx, input.serviceType, input.serviceId, "read");
			const jobs = (await myQueue.getJobs()).filter((job) =>
				input.serviceType === "compose"
					? job.data.applicationType === "compose" &&
						job.data.composeId === input.serviceId
					: job.data.applicationType === "application" &&
						job.data.applicationId === input.serviceId,
			);
			if (!jobs.length) return { waiting: null, active: null };
			const partitions = new Set(jobs.map((job) => job.partition));
			const all = (await myQueue.getJobs()).filter((job) =>
				partitions.has(job.partition),
			);
			const entries = (await describeQueue(all)).filter(
				(entry) => entry.serviceId === input.serviceId,
			);
			return {
				waiting: entries.find((entry) => entry.state === "waiting") ?? null,
				active: entries.find((entry) => entry.state === "active") ?? null,
			};
		}),

	serviceSetting: protectedProcedure
		.input(serviceInput)
		.query(async ({ ctx, input }) => {
			await loadService(ctx, input.serviceType, input.serviceId, "read");
			return getServiceDeploySetting(input.serviceId);
		}),

	setServiceSetting: protectedProcedure
		.input(serviceInput.extend({ stopRunningBuild: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			const service = await loadService(
				ctx,
				input.serviceType,
				input.serviceId,
				"create",
			);
			const saved = await saveServiceDeploySetting({
				service,
				stopRunningBuild: input.stopRunningBuild,
			});
			await audit(ctx, {
				action: "update",
				resourceType: input.serviceType,
				resourceId: service.serviceId,
				resourceName: service.appName,
				metadata: { stopRunningBuild: input.stopRunningBuild },
			});
			return saved;
		}),

	guards: protectedProcedure
		.input(z.object({ environmentId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await checkEnvironmentAccess(ctx as never, input.environmentId, "read");
			const guards = await getDeployGuards(input.environmentId);
			const freeze = activeFreeze(guards.freezeWindows);
			const pending = await db.query.abhashApproval.findMany({
				where: and(
					eq(abhashApproval.organizationId, ctx.session.activeOrganizationId),
					eq(abhashApproval.operation, DEPLOY_APPROVAL_OPERATION),
					eq(abhashApproval.status, "pending"),
				),
				orderBy: [desc(abhashApproval.createdAt)],
				limit: 50,
			});
			const environmentServices = new Set(
				(
					await db.query.applications.findMany({
						where: eq(applications.environmentId, input.environmentId),
						columns: { applicationId: true },
					})
				).map((row) => row.applicationId),
			);
			const composeIds = await db.query.compose.findMany({
				where: (c, { eq: equals }) =>
					equals(c.environmentId, input.environmentId),
				columns: { composeId: true },
			});
			for (const row of composeIds) environmentServices.add(row.composeId);
			return {
				...guards,
				frozen: freeze
					? {
							reason: freeze.window.reason,
							endsAt: freeze.endsAt.toISOString(),
							windowId: freeze.window.id,
						}
					: null,
				held: await listHeldDeploys(input.environmentId),
				approvals: pending
					.filter((approval) => {
						const id =
							(approval.input.applicationId as string | undefined) ??
							(approval.input.composeId as string | undefined);
						return !!id && environmentServices.has(id);
					})
					.map((approval) => ({
						id: approval.id,
						summary: approval.summary,
						requester: approval.requester.name ?? approval.requester.type,
						createdAt: approval.createdAt,
					})),
				canEdit: ctx.user.role === "owner" || ctx.user.role === "admin",
			};
		}),

	setGuards: adminProcedure
		.input(
			z.object({
				environmentId: z.string().min(1),
				freezeWindows: z.array(freezeWindow).max(30),
				requireApproval: z.boolean(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await checkEnvironmentAccess(ctx as never, input.environmentId, "read");
			for (const window of input.freezeWindows) {
				const problem = freezeWindowProblem(window as FreezeWindow);
				if (problem) {
					throw new TRPCError({ code: "BAD_REQUEST", message: problem });
				}
			}
			const saved = await saveDeployGuards(ctx.session.activeOrganizationId, {
				environmentId: input.environmentId,
				freezeWindows: input.freezeWindows as FreezeWindow[],
				requireApproval: input.requireApproval,
			});
			await audit(ctx, {
				action: "update",
				resourceType: "environment",
				resourceId: input.environmentId,
				resourceName: "Deploy guards",
				metadata: {
					freezeWindows: input.freezeWindows.length,
					requireApproval: input.requireApproval,
				},
			});
			return saved;
		}),

	/** Deploys a service now despite a freeze. The reason is kept in the audit log. */
	overrideFreeze: adminProcedure
		.input(serviceInput.extend({ reason: z.string().trim().min(3).max(300) }))
		.mutation(async ({ ctx, input }) => {
			const service = await loadService(
				ctx,
				input.serviceType,
				input.serviceId,
				"create",
			);
			const job = deployJobFor(
				service,
				await serverIdOf(input.serviceType, input.serviceId),
				{
					titleLog: "Deploy during a freeze",
					descriptionLog: `Override: ${input.reason}`,
					requestedBy: requesterFrom(ctx),
					pass: "override",
				},
			);
			const outcome = await myQueue.add("deployments", job);
			await audit(ctx, {
				action: "deploy",
				resourceType: input.serviceType,
				resourceId: service.serviceId,
				resourceName: service.appName,
				metadata: { freezeOverride: true, reason: input.reason },
			});
			return outcome;
		}),

	heldDeployNow: adminProcedure
		.input(
			z.object({
				id: z.string().min(1),
				reason: z.string().trim().min(3).max(300),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const held = await takeHeldDeploy(
				ctx.session.activeOrganizationId,
				input.id,
			);
			if (!held) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "That held deploy is gone. Someone may have released it.",
				});
			}
			const outcome = await myQueue.add("deployments", {
				...(held.job as unknown as DeploymentJob),
				pass: "override",
			});
			await audit(ctx, {
				action: "deploy",
				resourceType: held.serviceType,
				resourceId: held.serviceId,
				resourceName: held.serviceName,
				metadata: { freezeOverride: true, reason: input.reason, held: true },
			});
			return outcome;
		}),

	heldDrop: adminProcedure
		.input(z.object({ id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const held = await takeHeldDeploy(
				ctx.session.activeOrganizationId,
				input.id,
			);
			if (held) {
				await audit(ctx, {
					action: "cancel",
					resourceType: held.serviceType,
					resourceId: held.serviceId,
					resourceName: held.serviceName,
					metadata: { heldDeploy: true },
				});
			}
			return !!held;
		}),

	/** Other applications this one's image could go to, best matches first, and whether it can. */
	promoteTargets: protectedProcedure
		.input(z.object({ applicationId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await loadService(ctx, "application", input.applicationId, "read");
			const source = await inspectPromoteSource(input.applicationId);
			const visible = await visibleServices(ctx);
			const candidates = await db.query.applications.findMany({
				columns: {
					applicationId: true,
					name: true,
					appName: true,
					repository: true,
					owner: true,
					customGitUrl: true,
					dockerImage: true,
				},
				with: {
					environment: {
						columns: { name: true, environmentId: true, projectId: true },
						with: {
							project: { columns: { name: true, organizationId: true } },
						},
					},
				},
			});
			const targets = candidates
				.filter(
					(app) =>
						app.environment.project.organizationId ===
							ctx.session.activeOrganizationId &&
						app.applicationId !== input.applicationId &&
						(!visible || visible.includes(app.applicationId)),
				)
				.map((app) => {
					const side = {
						applicationId: app.applicationId,
						organizationId: app.environment.project.organizationId,
						name: app.name,
						appName: app.appName,
						environmentName: app.environment.name,
						projectName: app.environment.project.name,
						repository:
							app.repository && app.owner
								? `${app.owner}/${app.repository}`
								: (app.customGitUrl ?? app.dockerImage ?? null),
					};
					return {
						...side,
						environmentId: app.environment.environmentId,
						projectId: app.environment.projectId,
						score: promoteMatchScore(source.side, side),
					};
				})
				.sort((a, b) => b.score - a.score)
				.slice(0, 40);
			return {
				image: source.pinned?.ref ?? source.image,
				digest: source.pinned?.digest ?? null,
				refusal: promoteRefusal({
					source: source.side,
					target: { ...source.side, applicationId: "any-other" },
					runningImage: source.image,
					inRegistry: !!source.login,
				}),
				source: source.side,
				targets,
			};
		}),

	/** Deploys the source's running image on the target with no build. */
	promote: protectedProcedure
		.input(
			z.object({
				sourceApplicationId: z.string().min(1),
				targetApplicationId: z.string().min(1),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await loadService(ctx, "application", input.sourceApplicationId, "read");
			const target = await loadService(
				ctx,
				"application",
				input.targetApplicationId,
				"create",
			);
			const checked = await checkPromote(
				input.sourceApplicationId,
				input.targetApplicationId,
			).catch((error: unknown) => {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: error instanceof Error ? error.message : String(error),
				});
			});
			const title = promoteTitle(checked.source.side, checked.pinned.digest);
			const outcome = await myQueue.add(
				"deployments",
				deployJobFor(target, checked.target.serverId, {
					titleLog: title,
					descriptionLog: `Image ${checked.pinned.ref}`,
					requestedBy: requesterFrom(ctx),
					promote: {
						image: checked.pinned.ref,
						sourceApplicationId: input.sourceApplicationId,
					},
				}),
			);
			await audit(ctx, {
				action: "deploy",
				resourceType: "application",
				resourceId: target.serviceId,
				resourceName: target.appName,
				metadata: {
					promotedFrom: `${checked.source.side.environmentName}/${checked.source.side.name}`,
					image: checked.pinned.ref,
				},
			});
			return { ...outcome, title, image: checked.pinned.ref };
		}),
});
