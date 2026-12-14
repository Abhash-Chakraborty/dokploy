import { IS_CLOUD } from "@dokploy/server/constants";
import { db } from "@dokploy/server/db";
import {
	abhashMeshProvider,
	abhashServerGroup,
	abhashServerMesh,
	abhashServerMeta,
	server,
} from "@dokploy/server/db/schema";
import { enqueueJobForActor } from "@dokploy/server/services/abhash/agents";
import {
	addHostCron,
	listHostCron,
	removeHostCron,
} from "@dokploy/server/services/abhash/cron";
import {
	detectServerPublicAddress,
	serverPublicAddress,
	setServerPublicAddress,
} from "@dokploy/server/services/abhash/dns/server-address";
import {
	getEdgeServerIds,
	setEdgeForwarding,
} from "@dokploy/server/services/abhash/edge";
import {
	EVACUATE_JOB,
	type EvacuateInput,
	type EvacuationItem,
	findActiveEvacuation,
	latestEvacuation,
	startEvacuation,
} from "@dokploy/server/services/abhash/fleet/evacuate";
import { enqueueJob } from "@dokploy/server/services/abhash/jobs";
import {
	closeConnection,
	collectFacts,
	ensureMeta,
} from "@dokploy/server/services/abhash/ssh";
import { checkServicePermissionAndAccess } from "@dokploy/server/services/permission";
import {
	getAccessibleServerIds,
	getServicesByServerId,
} from "@dokploy/server/services/server";
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
} from "../../trpc";

const ownServer = async (organizationId: string, serverId: string) => {
	const row = await db.query.server.findFirst({
		where: and(
			eq(server.serverId, serverId),
			eq(server.organizationId, organizationId),
		),
		columns: { serverId: true, name: true },
	});
	if (!row)
		throw new TRPCError({ code: "NOT_FOUND", message: "Server not found" });
	return row;
};

const accessibleServer = async (
	ctx: {
		session: { userId: string; activeOrganizationId: string };
	},
	serverId: string,
) => {
	const row = await ownServer(ctx.session.activeOrganizationId, serverId);
	const accessibleIds = await getAccessibleServerIds(ctx.session);
	if (!accessibleIds.has(serverId))
		throw new TRPCError({ code: "NOT_FOUND", message: "Server not found" });
	return row;
};

export const abhashFleetRouter = createTRPCRouter({
	/** The latest "move all services" run for a server, with each service's state. */
	evacuation: protectedProcedure
		.input(z.object({ serverId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await accessibleServer(ctx, input.serverId);
			const job = await latestEvacuation(
				ctx.session.activeOrganizationId,
				input.serverId,
			);
			if (!job) return null;
			const jobInput = job.input as EvacuateInput;
			const stored = (job.result as { items?: EvacuationItem[] } | null)?.items;
			const items: EvacuationItem[] =
				stored ??
				jobInput.services.map((service) => ({
					...service,
					status: "waiting" as const,
				}));
			return {
				jobId: job.id,
				status: job.status,
				error: job.error,
				targetServerId: jobInput.targetServerId,
				removeSourceData: jobInput.removeSourceData,
				createdAt: job.createdAt,
				finishedAt: job.finishedAt,
				items,
			};
		}),

	/** Moves the picked services off a server one at a time, as a background job. */
	evacuate: protectedProcedure
		.input(
			z.object({
				serverId: z.string().min(1),
				targetServerId: z.string().min(1).nullable(),
				removeSourceData: z.boolean().default(false),
				services: z
					.array(
						z.object({
							serviceType: z.enum([
								"application",
								"compose",
								"postgres",
								"mysql",
								"mariadb",
								"mongo",
								"redis",
								"libsql",
							]),
							serviceId: z.string().min(1),
						}),
					)
					.min(1)
					.max(500),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const source = await accessibleServer(ctx, input.serverId);
			if (input.targetServerId === input.serverId) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Pick a different server to move the services to",
				});
			}
			if (input.targetServerId) {
				await accessibleServer(ctx, input.targetServerId);
			} else if (IS_CLOUD) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "The Dokploy server is not available as a target",
				});
			}
			if (await findActiveEvacuation(organizationId, input.serverId)) {
				throw new TRPCError({
					code: "CONFLICT",
					message: `Services are already being moved off ${source.name}`,
				});
			}
			const onServer = new Map(
				(await getServicesByServerId(input.serverId)).map((service) => [
					`${service.type}:${service.id}`,
					service,
				]),
			);
			const services: EvacuateInput["services"] = [];
			for (const picked of input.services) {
				const service = onServer.get(
					`${picked.serviceType}:${picked.serviceId}`,
				);
				if (!service) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: `A picked service is no longer on ${source.name}. Reopen the dialog and try again.`,
					});
				}
				// The same rights a single move takes: it removes the source service.
				await checkServicePermissionAndAccess(ctx, service.id, {
					service: ["create", "delete"],
					deployment: ["create"],
				});
				services.push({
					serviceType: service.type,
					serviceId: service.id,
					name: service.name,
					projectName: service.projectName,
				});
			}
			const actor = ctx.actor ?? {
				type: "user" as const,
				id: ctx.user.id,
				name: ctx.user.email,
			};
			try {
				const queued = await startEvacuation(
					{
						organizationId,
						sourceServerId: input.serverId,
						sourceName: source.name,
						targetServerId: input.targetServerId,
						removeSourceData: input.removeSourceData,
						services,
					},
					actor,
				);
				await audit(ctx, {
					action: "move",
					resourceType: "server",
					resourceId: input.serverId,
					resourceName: source.name,
					metadata: {
						job: EVACUATE_JOB,
						services: services.length,
						targetServerId: input.targetServerId,
						removeSourceData: input.removeSourceData,
						approval: !!queued.approval,
					},
				});
				return {
					jobId: queued.job?.id ?? null,
					approvalId: queued.approval?.id ?? null,
				};
			} catch (error) {
				if (error instanceof TRPCError) throw error;
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: error instanceof Error ? error.message : String(error),
				});
			}
		}),

	list: adminProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const servers = await db.query.server.findMany({
			where: eq(server.organizationId, organizationId),
			orderBy: [asc(server.name)],
			columns: {
				serverId: true,
				name: true,
				ipAddress: true,
				port: true,
				username: true,
				serverType: true,
				serverStatus: true,
			},
		});
		const meta = await db.query.abhashServerMeta.findMany({
			where: eq(abhashServerMeta.organizationId, organizationId),
		});
		const groups = await db.query.abhashServerGroup.findMany({
			where: eq(abhashServerGroup.organizationId, organizationId),
			orderBy: [asc(abhashServerGroup.name)],
		});
		const byServer = new Map(meta.map((row) => [row.serverId, row]));
		// Each network a server is on, for the address and status per network.
		const providers = await db.query.abhashMeshProvider.findMany({
			where: eq(abhashMeshProvider.organizationId, organizationId),
			columns: {
				id: true,
				name: true,
				kind: true,
				active: true,
				preferred: true,
			},
		});
		const memberships = providers.length
			? await db.query.abhashServerMesh.findMany({
					where: inArray(
						abhashServerMesh.providerId,
						providers.map((row) => row.id),
					),
					columns: {
						serverId: true,
						providerId: true,
						meshIp: true,
						status: true,
					},
				})
			: [];
		const networksOf = (serverId: string) =>
			memberships.flatMap((row) => {
				const provider = providers.find((entry) => entry.id === row.providerId);
				return row.serverId === serverId && provider?.active
					? [
							{
								providerId: row.providerId,
								name: provider.name,
								kind: provider.kind,
								preferred: provider.preferred,
								meshIp: row.meshIp,
								status: row.status,
							},
						]
					: [];
			});
		return {
			groups,
			servers: servers.map((row) => ({
				...row,
				meta: byServer.get(row.serverId) ?? null,
				networks: networksOf(row.serverId).sort(
					(a, b) =>
						Number(b.preferred) - Number(a.preferred) ||
						a.name.localeCompare(b.name),
				),
			})),
		};
	}),

	setMeta: adminProcedure
		.input(
			z.object({
				serverId: z.string(),
				tags: z.array(z.string().trim().min(1).max(40)).optional(),
				groupId: z.string().nullable().optional(),
				environmentLabel: z.string().trim().max(40).nullable().optional(),
				connectVia: z.enum(["public", "mesh"]).optional(),
				maintenance: z.boolean().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const target = await ownServer(organizationId, input.serverId);
			await ensureMeta(input.serverId, organizationId);
			const { serverId, ...values } = input;
			await db
				.update(abhashServerMeta)
				.set({ ...values, updatedAt: new Date() })
				.where(eq(abhashServerMeta.serverId, serverId));
			// A changed address means the pooled connection is stale.
			if (values.connectVia) closeConnection(serverId);
			await audit(ctx, {
				action: "update",
				resourceType: "server",
				resourceId: serverId,
				resourceName: target.name,
				metadata: values,
			});
			return true;
		}),

	/** Where public DNS for this server should point, and where that came from. */
	publicAddress: adminProcedure
		.input(z.object({ serverId: z.string() }))
		.query(async ({ ctx, input }) => {
			await ownServer(ctx.session.activeOrganizationId, input.serverId);
			return serverPublicAddress(input.serverId, { detectIfUnknown: false });
		}),

	/** Empty values hand the addresses back to detection. */
	setPublicAddress: adminProcedure
		.input(
			z.object({
				serverId: z.string(),
				ipv4: z.string().trim().max(15).nullable(),
				ipv6: z.string().trim().max(45).nullable(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const target = await ownServer(organizationId, input.serverId);
			await setServerPublicAddress(input.serverId, organizationId, input);
			await audit(ctx, {
				action: "update",
				resourceType: "server",
				resourceId: input.serverId,
				resourceName: target.name,
				metadata: { publicIpv4: input.ipv4, publicIpv6: input.ipv6 },
			});
			return serverPublicAddress(input.serverId, { detectIfUnknown: false });
		}),

	/** Asks the server for its public addresses now. */
	detectPublicAddress: adminProcedure
		.input(z.object({ serverId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			await ownServer(ctx.session.activeOrganizationId, input.serverId);
			try {
				await detectServerPublicAddress(input.serverId);
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: `Couldn't ask the server: ${
						error instanceof Error ? error.message : String(error)
					}`,
				});
			}
			return serverPublicAddress(input.serverId, { detectIfUnknown: false });
		}),

	/** Servers whose domains the main server's Traefik also routes. */
	edgeServers: protectedProcedure.query(() => getEdgeServerIds()),

	setEdgeForwarding: adminProcedure
		.input(z.object({ serverId: z.string(), enabled: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			const target = await ownServer(
				ctx.session.activeOrganizationId,
				input.serverId,
			);
			const result = await setEdgeForwarding(
				input.serverId,
				input.enabled,
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "server",
				resourceId: input.serverId,
				resourceName: target.name,
				metadata: { edgeForwarding: input.enabled },
			});
			return result;
		}),

	/** Accepts a changed host key, after a person has checked why it changed. */
	acceptHostKey: adminProcedure
		.input(z.object({ serverId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const target = await ownServer(organizationId, input.serverId);
			await db
				.update(abhashServerMeta)
				.set({ hostKey: null, hostKeyMismatch: false, updatedAt: new Date() })
				.where(eq(abhashServerMeta.serverId, input.serverId));
			closeConnection(input.serverId);
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceId: input.serverId,
				resourceName: `host key accepted: ${target.name}`,
			});
			return true;
		}),

	refresh: adminProcedure
		.input(z.object({ serverId: z.string().optional() }))
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			if (input.serverId) {
				await ownServer(organizationId, input.serverId);
				return collectFacts(input.serverId, organizationId);
			}
			const job = await enqueueJob(
				"fleet.collect-facts",
				{ organizationId },
				{
					actor: { type: "user", id: ctx.user.id, name: ctx.user.email },
					organizationId,
				},
			);
			return { jobId: job.id };
		}),

	/**
	 * Bootstrap, patch, clean up or run a command; all of them are jobs.
	 * One flat input, because the OpenAPI generator only understands a
	 * plain object; the fields each action needs are checked here.
	 */
	run: adminProcedure
		.input(
			z.object({
				action: z.enum(["bootstrap", "exec", "patch", "cleanup"]),
				serverId: z.string().optional(),
				serverIds: z.array(z.string()).optional(),
				command: z.string().max(8_000).optional(),
				mode: z
					.enum(["parallel", "rolling", "serial"])
					.default("rolling")
					.optional(),
				batchSize: z.number().int().min(1).max(50).optional(),
				stopOnFailure: z.boolean().optional(),
				baseline: z.boolean().optional(),
				hardenSsh: z.boolean().optional(),
				installDocker: z.boolean().optional(),
				reboot: z.boolean().optional(),
				olderThanHours: z.number().int().min(1).max(8760).optional(),
				pruneVolumes: z.boolean().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const { action, ...rest } = input;
			const ids =
				action === "bootstrap"
					? input.serverId
						? [input.serverId]
						: []
					: (input.serverIds ?? []);
			if (ids.length === 0) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						action === "bootstrap"
							? "serverId is required"
							: "serverIds is required",
				});
			}
			if (action === "exec" && !input.command) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "command is required",
				});
			}
			for (const id of ids) await ownServer(organizationId, id);
			const payload =
				action === "bootstrap"
					? {
							organizationId,
							serverId: ids[0],
							baseline: rest.baseline ?? true,
							hardenSsh: rest.hardenSsh ?? true,
							installDocker: rest.installDocker ?? true,
						}
					: action === "exec"
						? {
								organizationId,
								serverIds: ids,
								command: rest.command,
								mode: rest.mode ?? "rolling",
								batchSize: rest.batchSize ?? 5,
								stopOnFailure: rest.stopOnFailure ?? true,
							}
						: action === "patch"
							? {
									organizationId,
									serverIds: ids,
									batchSize: rest.batchSize ?? 1,
									reboot: rest.reboot ?? true,
								}
							: {
									organizationId,
									serverIds: ids,
									olderThanHours: rest.olderThanHours ?? 168,
									pruneVolumes: rest.pruneVolumes ?? false,
								};
			try {
				const queued = await enqueueJobForActor(`fleet.${action}`, payload, {
					actor: ctx.actor ?? {
						type: "user",
						id: ctx.user.id,
						name: ctx.user.email,
					},
					organizationId,
				});
				await audit(ctx, {
					action: "run",
					resourceType: "server",
					resourceName: `fleet.${action}`,
					metadata: {
						servers: ids.length,
						approval: !!queued.approval,
						...(input.command ? { command: input.command } : {}),
					},
				});
				return {
					jobId: queued.job?.id ?? null,
					approvalId: queued.approval?.id ?? null,
				};
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: error instanceof Error ? error.message : String(error),
				});
			}
		}),

	groups: createTRPCRouter({
		create: adminProcedure
			.input(
				z.object({
					name: z.string().trim().min(1).max(60),
					description: z.string().trim().max(300).default(""),
				}),
			)
			.mutation(async ({ ctx, input }) => {
				const [row] = await db
					.insert(abhashServerGroup)
					.values({
						...input,
						organizationId: ctx.session.activeOrganizationId,
					})
					.returning();
				await audit(ctx, {
					action: "create",
					resourceType: "server",
					resourceId: row?.id,
					resourceName: `group ${input.name}`,
				});
				return row;
			}),

		remove: adminProcedure
			.input(z.object({ id: z.string() }))
			.mutation(async ({ ctx, input }) => {
				await db
					.delete(abhashServerGroup)
					.where(
						and(
							eq(abhashServerGroup.id, input.id),
							eq(
								abhashServerGroup.organizationId,
								ctx.session.activeOrganizationId,
							),
						),
					);
				await audit(ctx, {
					action: "delete",
					resourceType: "server",
					resourceId: input.id,
					resourceName: "server group",
				});
				return true;
			}),
	}),
	cron: createTRPCRouter({
		list: adminProcedure
			.input(z.object({ serverId: z.string() }))
			.query(async ({ ctx, input }) => {
				await ownServer(ctx.session.activeOrganizationId, input.serverId);
				try {
					return await listHostCron(input.serverId);
				} catch (error) {
					throw new TRPCError({
						code: "BAD_GATEWAY",
						message: `Could not read the crontabs: ${error instanceof Error ? error.message : String(error)}`,
					});
				}
			}),

		add: adminProcedure
			.input(
				z.object({
					serverId: z.string(),
					name: z.string().trim().max(80).default(""),
					schedule: z.string().trim().min(1).max(120),
					user: z.string().trim().min(1).max(32).default("root"),
					command: z.string().trim().min(1).max(1_000),
				}),
			)
			.mutation(async ({ ctx, input }) => {
				const target = await ownServer(
					ctx.session.activeOrganizationId,
					input.serverId,
				);
				const { serverId, ...entry } = input;
				try {
					const managedId = await addHostCron(serverId, entry);
					await audit(ctx, {
						action: "create",
						resourceType: "server",
						resourceId: serverId,
						resourceName: `${target.name} cron`,
						metadata: { managedId, ...entry },
					});
					return { managedId };
				} catch (error) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: error instanceof Error ? error.message : String(error),
					});
				}
			}),

		remove: adminProcedure
			.input(z.object({ serverId: z.string(), managedId: z.string() }))
			.mutation(async ({ ctx, input }) => {
				const target = await ownServer(
					ctx.session.activeOrganizationId,
					input.serverId,
				);
				try {
					await removeHostCron(input.serverId, input.managedId);
				} catch (error) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: error instanceof Error ? error.message : String(error),
					});
				}
				await audit(ctx, {
					action: "delete",
					resourceType: "server",
					resourceId: input.serverId,
					resourceName: `${target.name} cron`,
					metadata: { managedId: input.managedId },
				});
				return true;
			}),
	}),
});
