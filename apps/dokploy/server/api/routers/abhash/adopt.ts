import {
	assertServerAccess,
	findEnvironmentById,
	findProjectById,
	IS_CLOUD,
} from "@dokploy/server";
import {
	type AdoptKind,
	type AdoptRecord,
	findRecord,
	importItem,
	listRecords,
	listUnmanaged,
	previewImport,
	removeOriginals,
	serviceOf,
	switchOver,
} from "@dokploy/server/services/abhash/adopt";
import { assertHostRunsServices } from "@dokploy/server/services/abhash/builds/placement";
import {
	addNewService,
	checkPermission,
	checkServiceAccess,
	checkServicePermissionAndAccess,
} from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { createTRPCRouter, protectedProcedure } from "../../trpc";

type Ctx = Parameters<typeof checkPermission>[0] & {
	session: { userId: string; activeOrganizationId: string };
};

const asTrpc = (error: unknown) =>
	error instanceof TRPCError
		? error
		: new TRPCError({
				code: "BAD_REQUEST",
				message: error instanceof Error ? error.message : String(error),
			});

// "local" and an empty value both mean the Dokploy host.
const serverIdOf = (value?: string | null) =>
	value && value !== "local" ? value : null;

const kindOf = (value: string): AdoptKind => {
	if (value === "compose" || value === "container") return value;
	throw new TRPCError({
		code: "BAD_REQUEST",
		message: "kind is compose or container",
	});
};

const guardServer = async (ctx: Ctx, rawServerId?: string | null) => {
	await checkPermission(ctx, { service: ["create"] });
	const serverId = serverIdOf(rawServerId);
	if (!serverId && IS_CLOUD) {
		throw new TRPCError({
			code: "UNAUTHORIZED",
			message: "Pick a server",
		});
	}
	await assertServerAccess(ctx.session, serverId);
	return serverId;
};

const guardRecord = async (ctx: Ctx, recordId: string) => {
	const organizationId = ctx.session.activeOrganizationId;
	let record: AdoptRecord;
	try {
		record = await findRecord(organizationId, recordId);
	} catch (error) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: error instanceof Error ? error.message : String(error),
		});
	}
	await assertServerAccess(ctx.session, record.serverId);
	await checkServicePermissionAndAccess(ctx, record.serviceId, {
		deployment: ["create"],
	});
	return record;
};

const serverInput = z.object({
	serverId: z
		.string()
		.optional()
		.describe("Server id; leave out or use 'local' for the Dokploy host."),
});

export const abhashAdoptRouter = createTRPCRouter({
	/** Containers and compose projects on a server that Dokploy did not create. */
	list: protectedProcedure.input(serverInput).query(async ({ ctx, input }) => {
		const serverId = await guardServer(ctx, input.serverId);
		const organizationId = ctx.session.activeOrganizationId;
		let found: Awaited<ReturnType<typeof listUnmanaged>>;
		try {
			found = await listUnmanaged(serverId);
		} catch (error) {
			throw asTrpc(error);
		}
		const records = (await listRecords(organizationId)).filter(
			(record) => record.serverId === serverId && record.status !== "removed",
		);
		const imports = (
			await Promise.all(
				records.map(async (record) => {
					const service = await serviceOf(record);
					if (!service || service.organizationId !== organizationId) {
						return null;
					}
					return {
						id: record.id,
						kind: record.kind,
						source: record.source,
						status: record.status,
						serviceType: record.serviceType,
						serviceId: record.serviceId,
						serviceName: service.name,
						projectId: record.projectId,
						environmentId: record.environmentId,
						stopped: record.stopped.map((c) => c.id),
						lastError: record.lastError,
						updatedAt: record.updatedAt,
					};
				}),
			)
		).filter((entry) => entry !== null);
		return { serverId, ...found, imports };
	}),

	/** What an import would create, without creating it. Env values are left out. */
	preview: protectedProcedure
		.input(
			serverInput.extend({
				kind: z.string().describe("compose or container"),
				name: z
					.string()
					.min(1)
					.describe("The compose project name, or the container id or name."),
			}),
		)
		.query(async ({ ctx, input }) => {
			const serverId = await guardServer(ctx, input.serverId);
			try {
				return await previewImport(serverId, kindOf(input.kind), input.name);
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	/** Creates a Dokploy service from it. Nothing is stopped or deployed. */
	import: protectedProcedure
		.input(
			serverInput.extend({
				kind: z.enum(["compose", "container"]),
				name: z.string().min(1),
				projectId: z.string().min(1),
				environmentId: z.string().min(1),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const serverId = await guardServer(ctx, input.serverId);
			await assertHostRunsServices(serverId);
			const environment = await findEnvironmentById(input.environmentId);
			const project = await findProjectById(environment.projectId);
			if (
				project.projectId !== input.projectId ||
				project.organizationId !== ctx.session.activeOrganizationId
			) {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message: "You are not authorized to access this project",
				});
			}
			await checkServiceAccess(ctx, project.projectId, "create");
			try {
				const result = await importItem({
					organizationId: ctx.session.activeOrganizationId,
					serverId,
					kind: input.kind,
					name: input.name,
					projectId: project.projectId,
					environmentId: input.environmentId,
				});
				await addNewService(ctx, result.serviceId);
				await audit(ctx, {
					action: "import",
					resourceType: result.serviceType,
					resourceId: result.serviceId,
					resourceName: result.appName,
				});
				return {
					importId: result.record.id,
					serviceType: result.serviceType,
					serviceId: result.serviceId,
					appName: result.appName,
					projectId: result.projectId,
					environmentId: result.environmentId,
				};
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	/**
	 * Stops the original containers, deploys the imported service on the same
	 * volumes, and starts the originals again if the deploy fails.
	 */
	switchOver: protectedProcedure
		.input(z.object({ importId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const record = await guardRecord(ctx, input.importId);
			try {
				const result = await switchOver(
					ctx.session.activeOrganizationId,
					record.id,
				);
				await audit(ctx, {
					action: "deploy",
					resourceType: record.serviceType,
					resourceId: record.serviceId,
					resourceName: record.source,
					metadata: {
						adopt: "switch-over",
						ok: result.ok,
						stopped: result.stopped.map((c) => c.id),
					},
				});
				return {
					ok: result.ok,
					stopped: result.stopped.map((c) => c.id),
					error: result.ok ? null : result.error,
					restored: result.ok ? null : result.restored,
					restoreError: result.ok ? null : (result.restoreError ?? null),
				};
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	/** docker rm on exactly the original containers the switch-over stopped. */
	removeOriginals: protectedProcedure
		.input(z.object({ importId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const record = await guardRecord(ctx, input.importId);
			try {
				const result = await removeOriginals(
					ctx.session.activeOrganizationId,
					record.id,
				);
				await audit(ctx, {
					action: "delete",
					resourceType: "docker",
					resourceName: record.source,
					metadata: { adopt: "remove-originals", removed: result.removed },
				});
				return result;
			} catch (error) {
				throw asTrpc(error);
			}
		}),
});
