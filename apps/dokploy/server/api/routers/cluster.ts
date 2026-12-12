import {
	assertServerAccess,
	type DockerNode,
	execAsync,
	execAsyncRemote,
	findServerById,
	getAccessibleServerIds,
	getRemoteDocker,
	getServicesByServerId,
} from "@dokploy/server";
import { db } from "@dokploy/server/db";
import { server } from "@dokploy/server/db/schema";
import {
	joinServerToSwarm,
	managerJoinInfo,
} from "@dokploy/server/services/abhash/fleet/swarm-join";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { quote } from "shell-quote";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { getLocalServerIp } from "@/server/wss/terminal";
import {
	createTRPCRouter,
	requireSensitiveVerification,
	withPermission,
} from "../trpc";

const assertManagerAccess = async (
	ctx: { session: { userId: string; activeOrganizationId: string } },
	serverId: string | undefined,
) => {
	await assertServerAccess(ctx.session, serverId ?? null);
	if (serverId) {
		const targetServer = await findServerById(serverId);
		if (targetServer.organizationId !== ctx.session.activeOrganizationId) {
			throw new TRPCError({
				code: "UNAUTHORIZED",
				message: "You don't have access to this server.",
			});
		}
	}
};

export const clusterRouter = createTRPCRouter({
	getNodes: withPermission("docker", "read")
		.input(
			z.object({
				serverId: z.string().optional(),
			}),
		)
		.query(async ({ input, ctx }) => {
			await assertServerAccess(ctx.session, input.serverId ?? null);
			if (input.serverId) {
				const targetServer = await findServerById(input.serverId);
				if (targetServer.organizationId !== ctx.session.activeOrganizationId) {
					throw new TRPCError({
						code: "UNAUTHORIZED",
						message: "You don't have access to this server.",
					});
				}
			}
			const docker = await getRemoteDocker(input.serverId);
			const workers: DockerNode[] = await docker.listNodes();
			return workers;
		}),

	removeWorker: withPermission("server", "delete")
		.use(requireSensitiveVerification)
		.input(
			z.object({
				nodeId: z.string(),
				serverId: z.string().optional(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			await assertServerAccess(ctx.session, input.serverId ?? null);
			if (input.serverId) {
				const targetServer = await findServerById(input.serverId);
				if (targetServer.organizationId !== ctx.session.activeOrganizationId) {
					throw new TRPCError({
						code: "UNAUTHORIZED",
						message: "You don't have access to this server.",
					});
				}
			}
			try {
				const drainCommand = `docker node update --availability drain ${quote([input.nodeId])}`;
				const removeCommand = `docker node rm ${quote([input.nodeId])} --force`;

				if (input.serverId) {
					await execAsyncRemote(input.serverId, drainCommand);
					await execAsyncRemote(input.serverId, removeCommand);
				} else {
					await execAsync(drainCommand);
					await execAsync(removeCommand);
				}
				await audit(ctx, {
					action: "delete",
					resourceType: "cluster",
					resourceId: input.nodeId,
					resourceName: input.nodeId,
				});
				return true;
			} catch (error) {
				throw new TRPCError({
					code: "INTERNAL_SERVER_ERROR",
					message: "Error removing the node",
					cause: error,
				});
			}
		}),

	addWorker: withPermission("server", "create")
		.input(
			z.object({
				serverId: z.string().optional(),
			}),
		)
		.query(async ({ input, ctx }) => {
			await assertServerAccess(ctx.session, input.serverId ?? null);
			if (input.serverId) {
				const targetServer = await findServerById(input.serverId);
				if (targetServer.organizationId !== ctx.session.activeOrganizationId) {
					throw new TRPCError({
						code: "UNAUTHORIZED",
						message: "You don't have access to this server.",
					});
				}
			}
			const docker = await getRemoteDocker(input.serverId);
			const result = await docker.swarmInspect();
			const docker_version = await docker.version();
			const info = await docker.info();

			const swarmNodeAddr = info?.Swarm?.NodeAddr;
			let ip = swarmNodeAddr || (await getLocalServerIp());
			if (!swarmNodeAddr && input.serverId) {
				const server = await findServerById(input.serverId);
				ip = server?.ipAddress;
			}

			return {
				command: `docker swarm join --token ${result.JoinTokens.Worker} ${ip}:2377`,
				version: docker_version.Version,
			};
		}),

	addManager: withPermission("server", "create")
		.input(
			z.object({
				serverId: z.string().optional(),
			}),
		)
		.query(async ({ input, ctx }) => {
			await assertServerAccess(ctx.session, input.serverId ?? null);
			if (input.serverId) {
				const targetServer = await findServerById(input.serverId);
				if (targetServer.organizationId !== ctx.session.activeOrganizationId) {
					throw new TRPCError({
						code: "UNAUTHORIZED",
						message: "You don't have access to this server.",
					});
				}
			}
			const docker = await getRemoteDocker(input.serverId);
			const result = await docker.swarmInspect();
			const docker_version = await docker.version();
			const info = await docker.info();

			const swarmNodeAddr = info?.Swarm?.NodeAddr;
			let ip = swarmNodeAddr || (await getLocalServerIp());
			if (!swarmNodeAddr && input.serverId) {
				const server = await findServerById(input.serverId);
				ip = server?.ipAddress;
			}
			return {
				command: `docker swarm join --token ${result.JoinTokens.Manager} ${ip}:2377`,
				version: docker_version.Version,
			};
		}),

	joinOptions: withPermission("server", "create")
		.input(z.object({ serverId: z.string().optional() }))
		.query(async ({ input, ctx }) => {
			await assertManagerAccess(ctx, input.serverId);
			const manager = await managerJoinInfo(input.serverId ?? null);
			const accessibleIds = await getAccessibleServerIds(ctx.session);
			const rows = await db.query.server.findMany({
				where: and(
					eq(server.organizationId, ctx.session.activeOrganizationId),
					eq(server.serverStatus, "active"),
					isNotNull(server.sshKeyId),
				),
				columns: {
					serverId: true,
					name: true,
					ipAddress: true,
					serverType: true,
				},
				orderBy: desc(server.createdAt),
			});
			return {
				address: manager.address,
				servers: rows.filter(
					(row) =>
						row.serverId !== input.serverId && accessibleIds.has(row.serverId),
				),
			};
		}),

	joinServer: withPermission("server", "create")
		.input(
			z.object({
				serverId: z.string().optional(),
				joinServerId: z.string().min(1),
				role: z.enum(["worker", "manager"]),
				address: z.string().trim().min(1).max(255),
				leaveCurrentSwarm: z.boolean().default(false),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			await assertManagerAccess(ctx, input.serverId);
			await assertManagerAccess(ctx, input.joinServerId);
			const joining = await findServerById(input.joinServerId);
			if (joining.serverStatus !== "active" || !joining.sshKeyId) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: `${joining.name} is not connected over SSH.`,
				});
			}
			const dokployServices = input.leaveCurrentSwarm
				? (await getServicesByServerId(joining.serverId)).length
				: 0;
			try {
				const result = await joinServerToSwarm({
					managerServerId: input.serverId ?? null,
					serverId: joining.serverId,
					serverName: joining.name,
					role: input.role,
					address: input.address,
					leaveCurrentSwarm: input.leaveCurrentSwarm,
					dokployServices,
				});
				await audit(ctx, {
					action: "create",
					resourceType: "cluster",
					resourceId: result.nodeId,
					resourceName: joining.name,
					metadata: {
						role: input.role,
						joinedServerId: joining.serverId,
						leftSwarm: result.leftSwarm,
					},
				});
				return result;
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: error instanceof Error ? error.message : String(error),
					cause: error,
				});
			}
		}),
});
