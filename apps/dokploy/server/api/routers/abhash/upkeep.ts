import { IS_CLOUD } from "@dokploy/server/constants";
import {
	parseServiceInventory,
	SERVICE_INVENTORY_SCRIPT,
} from "@dokploy/server/services/abhash/upkeep/logic";
import {
	notifyDrillFailure,
	recoveryDrillRunning,
	recoveryStatus,
	runRecoveryDrill,
} from "@dokploy/server/services/abhash/upkeep/recovery";
import { upkeepReport } from "@dokploy/server/services/abhash/upkeep/report";
import {
	applyRightsizing,
	listRightsizing,
	RIGHTSIZE_KINDS,
} from "@dokploy/server/services/abhash/upkeep/rightsizing";
import {
	measureContainerLogs,
	upkeepTargets,
} from "@dokploy/server/services/abhash/upkeep/samples";
import {
	capDaemonLogs,
	getTidyPolicy,
	listContainerLogs,
	setTidyPolicy,
	shrinkContainerLogs,
} from "@dokploy/server/services/abhash/upkeep/tidy";
import {
	assertServerAccess,
	getAccessibleServerIds,
} from "@dokploy/server/services/server";
import {
	execAsync,
	execAsyncRemote,
} from "@dokploy/server/utils/process/execAsync";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { adminProcedure, createTRPCRouter } from "../../trpc";

const target = z.object({ serverId: z.string().min(1).nullable() });
const kind = z.enum(RIGHTSIZE_KINDS);

const asBadRequest = (error: unknown): never => {
	if (error instanceof TRPCError) throw error;
	throw new TRPCError({
		code: "BAD_REQUEST",
		message: error instanceof Error ? error.message : String(error),
	});
};

export const abhashUpkeepRouter = createTRPCRouter({
	/** Disk trend, growers, certificates, backups, drills and leftovers per server. */
	report: adminProcedure
		.input(z.object({ fresh: z.boolean().optional() }).optional())
		.query(async ({ ctx, input }) =>
			upkeepReport(ctx.session.activeOrganizationId, {
				fresh: input?.fresh,
				serverIds: await getAccessibleServerIds(ctx.session),
			}),
		),

	/** Container log size and services without limits, per server. */
	logs: adminProcedure.query(async ({ ctx }) => {
		const accessible = await getAccessibleServerIds(ctx.session);
		const targets = (
			await upkeepTargets(ctx.session.activeOrganizationId)
		).filter((row) => row.serverId === null || accessible.has(row.serverId));
		return Promise.all(
			targets.map(async ({ serverId }) => {
				const run = (command: string) =>
					serverId ? execAsyncRemote(serverId, command) : execAsync(command);
				const [logs, inventory] = await Promise.all([
					measureContainerLogs(serverId).catch(() => null),
					run(SERVICE_INVENTORY_SCRIPT)
						.then((result) => parseServiceInventory(result.stdout))
						.catch(() => null),
				]);
				return {
					serverId,
					bytes: logs?.bytes ?? null,
					daemonLimited: logs?.daemonLimited ?? false,
					unlimited:
						logs && inventory && !logs.daemonLimited
							? inventory.filter((row) => !row.logDriver).length
							: 0,
				};
			}),
		);
	}),

	/** Each container's log files on one server, biggest first. */
	containerLogs: adminProcedure.input(target).query(async ({ ctx, input }) => {
		await assertServerAccess(ctx.session, input.serverId);
		try {
			return await listContainerLogs(input.serverId);
		} catch (error) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: error instanceof Error ? error.message : String(error),
			});
		}
	}),

	shrinkContainerLogs: adminProcedure
		.input(
			target.extend({
				containerIds: z
					.array(z.string().regex(/^[0-9a-f]{64}$/))
					.min(1)
					.max(500),
				keepMb: z.number().int().min(0).max(1024),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await assertServerAccess(ctx.session, input.serverId);
			const result = await shrinkContainerLogs(
				input.serverId,
				input.containerIds,
				input.keepMb,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "server",
				resourceId: input.serverId ?? undefined,
				resourceName: input.serverId ?? "Dokploy host",
				metadata: {
					containerLogs:
						input.keepMb === 0 ? "cleared" : `kept ${input.keepMb} MB`,
					containers: input.containerIds.length,
					freedBytes: result.freedBytes,
				},
			});
			return result;
		}),

	tidyPolicy: adminProcedure.input(target).query(async ({ ctx, input }) => {
		await assertServerAccess(ctx.session, input.serverId);
		return getTidyPolicy(input.serverId);
	}),

	setTidyPolicy: adminProcedure
		.input(
			target.extend({
				enabled: z.boolean(),
				journalSizeMb: z.number().int().min(16).max(65_536),
				// 0 keeps old entries, within the size.
				journalDays: z.number().int().min(0).max(3650).optional(),
				// 0 turns the container log trim off.
				containerLogMaxMb: z.number().int().min(0).max(10_240).optional(),
				platformImages: z.boolean().optional(),
				journal: z.boolean().optional(),
				packages: z.boolean().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await assertServerAccess(ctx.session, input.serverId);
			const current = await getTidyPolicy(input.serverId);
			const containerLogMaxMb =
				input.containerLogMaxMb ?? current.containerLogMaxMb;
			const policy = await setTidyPolicy(
				input.serverId,
				{
					enabled: input.enabled,
					journalSizeMb: input.journalSizeMb,
					journalDays: input.journalDays ?? current.journalDays,
					containerLogMaxMb,
					platformImages: input.platformImages ?? current.platformImages,
					journal: input.journal ?? current.journal,
					packages: input.packages ?? current.packages,
				},
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "server",
				resourceId: input.serverId ?? undefined,
				resourceName: input.serverId ?? "Dokploy host",
				metadata: {
					systemTidy: input.enabled,
					journalSizeMb: input.journalSizeMb,
					containerLogMaxMb,
				},
			});
			return policy;
		}),

	/**
	 * Adds log limits to the server's daemon.json when it has none. Never
	 * restarts Docker, so only containers created after its next restart
	 * get them.
	 */
	capContainerLogs: adminProcedure
		.input(target)
		.mutation(async ({ ctx, input }) => {
			await assertServerAccess(ctx.session, input.serverId);
			const result = await capDaemonLogs(input.serverId).catch(asBadRequest);
			if (result.state === "added") {
				await audit(ctx, {
					action: "update",
					resourceType: "server",
					resourceId: input.serverId ?? undefined,
					resourceName: input.serverId ?? "Dokploy host",
					metadata: {
						daemonLogLimits: `${result.limits.maxSizeMb}m x ${result.limits.maxFiles}`,
					},
				});
			}
			return result;
		}),

	recovery: adminProcedure.query(async ({ ctx }) => ({
		...(await recoveryStatus(ctx.session.activeOrganizationId)),
		running: recoveryDrillRunning(ctx.session.activeOrganizationId),
		cloud: IS_CLOUD,
	})),

	/** Starts the restore drill of Dokploy's own backup; poll `recovery`. */
	runRecoveryDrill: adminProcedure.mutation(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		if (IS_CLOUD) asBadRequest(new Error("Dokploy Cloud backs itself up"));
		if (recoveryDrillRunning(organizationId)) {
			throw new TRPCError({
				code: "CONFLICT",
				message: "A recovery drill is already running",
			});
		}
		void runRecoveryDrill({ organizationId, trigger: "manual" })
			.then((drill) => (drill ? notifyDrillFailure(organizationId, drill) : 0))
			.catch(() => undefined);
		await audit(ctx, {
			action: "run",
			resourceType: "settings",
			resourceName: "recovery-drill",
		});
		return { started: true };
	}),

	rightsizing: adminProcedure
		.input(
			z.object({ kind: kind.optional(), id: z.string().optional() }).optional(),
		)
		.query(({ ctx, input }) =>
			listRightsizing(
				ctx.session.activeOrganizationId,
				input?.kind && input.id
					? { kind: input.kind, id: input.id }
					: undefined,
			),
		),

	applyRightsizing: adminProcedure
		.input(z.object({ kind, id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const result = await applyRightsizing(
				ctx.session.activeOrganizationId,
				input.kind,
				input.id,
			).catch(asBadRequest);
			await audit(ctx, {
				action: "update",
				resourceType: input.kind === "application" ? "application" : "service",
				resourceId: input.id,
				resourceName: result.name,
				metadata: { rightsizing: result.applied },
			});
			return result;
		}),
});
