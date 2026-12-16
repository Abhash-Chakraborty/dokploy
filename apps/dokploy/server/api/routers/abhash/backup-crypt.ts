import { IS_CLOUD } from "@dokploy/server/constants";
import { db } from "@dokploy/server/db";
import { destinations } from "@dokploy/server/db/schema";
import {
	BackupKeyRequired,
	isAgeRecipient,
	isSealedBackup,
	WrongBackupKey,
} from "@dokploy/server/services/abhash/backup-crypt/age";
import {
	backupTarget,
	lastVerifications,
	latestBackupFile,
	type VerifyTarget,
	verifyLatestBackup,
	volumeTarget,
} from "@dokploy/server/services/abhash/backup-crypt/verify";
import { recoveryRecipient } from "@dokploy/server/services/abhash/recovery";
import { findDestinationById } from "@dokploy/server/services/destination";
import {
	checkServicePermissionAndAccess,
	findMemberByUserId,
} from "@dokploy/server/services/permission";
import { findServerById } from "@dokploy/server/services/server";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
} from "../../trpc";

type Ctx = Parameters<typeof checkServicePermissionAndAccess>[0];

const targetInput = z
	.object({
		backupId: z.string().min(1).optional(),
		volumeBackupId: z.string().min(1).optional(),
	})
	.refine(
		(input) => Boolean(input.backupId) !== Boolean(input.volumeBackupId),
		"Pass either a backupId or a volumeBackupId",
	);

/**
 * Loads what to verify and checks the caller may restore it: verifying reads
 * the whole backup, so it asks for the same right a restore does.
 */
const resolveTarget = async (
	ctx: Ctx,
	input: z.infer<typeof targetInput>,
	action: "read" | "restore",
): Promise<VerifyTarget> => {
	const target = input.backupId
		? await backupTarget(input.backupId)
		: await volumeTarget(input.volumeBackupId ?? "");
	if (target.destination.organizationId !== ctx.session.activeOrganizationId) {
		throw new TRPCError({
			code: "UNAUTHORIZED",
			message: "You don't have access to this destination.",
		});
	}
	if (target.kind === "backup") {
		const { backup } = target;
		const serviceId =
			backup.postgresId ||
			backup.mysqlId ||
			backup.mariadbId ||
			backup.mongoId ||
			backup.libsqlId ||
			backup.composeId;
		if (serviceId) {
			await checkServicePermissionAndAccess(ctx, serviceId, {
				backup: [action],
			});
		} else {
			if (IS_CLOUD) {
				throw new TRPCError({ code: "NOT_FOUND", message: "Not available" });
			}
			const member = await findMemberByUserId(
				ctx.user.id,
				ctx.session.activeOrganizationId,
			);
			if (member.role !== "owner" && member.role !== "admin") {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message: "Only owners and admins can verify Dokploy's own backups",
				});
			}
		}
	} else {
		const vb = target.volumeBackup;
		const serviceId =
			vb.applicationId ||
			vb.postgresId ||
			vb.mysqlId ||
			vb.mariadbId ||
			vb.mongoId ||
			vb.redisId ||
			vb.libsqlId ||
			vb.composeId;
		if (serviceId) {
			await checkServicePermissionAndAccess(ctx, serviceId, {
				volumeBackup: [action],
			});
		}
	}
	if (target.serverId) {
		const server = await findServerById(target.serverId);
		if (server.organizationId !== ctx.session.activeOrganizationId) {
			throw new TRPCError({
				code: "UNAUTHORIZED",
				message: "You don't have access to this server.",
			});
		}
	}
	return target;
};

const asTrpc = (error: unknown) => {
	if (error instanceof TRPCError) return error;
	return new TRPCError({
		code: "BAD_REQUEST",
		message: error instanceof Error ? error.message : String(error),
	});
};

export const abhashBackupCryptRouter = createTRPCRouter({
	/** What the encryption dialog shows for one destination. */
	destinationEncryption: adminProcedure
		.input(z.object({ destinationId: z.string().min(1) }))
		.query(async ({ input, ctx }) => {
			const destination = await findDestinationById(input.destinationId);
			if (destination.organizationId !== ctx.session.activeOrganizationId) {
				throw new TRPCError({ code: "UNAUTHORIZED" });
			}
			const master = await recoveryRecipient(destination.destinationId);
			return {
				enabled: destination.ageEncryption,
				ownRecipient: destination.ageRecipient,
				masterRecipient: master,
				legacyCrypt: destination.encryptionEnabled,
			};
		}),

	/**
	 * Turns age encryption on or off for a destination. Only these two
	 * columns change, so the bucket keys are never sent or overwritten.
	 */
	setDestinationEncryption: adminProcedure
		.input(
			z.object({
				destinationId: z.string().min(1),
				enabled: z.boolean(),
				/** A destination's own public key; null uses the master key. */
				recipient: z.string().trim().nullable().default(null),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			const destination = await findDestinationById(input.destinationId);
			if (destination.organizationId !== ctx.session.activeOrganizationId) {
				throw new TRPCError({ code: "UNAUTHORIZED" });
			}
			const recipient = input.recipient || null;
			if (recipient && !isAgeRecipient(recipient)) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						"That isn't an age public key. It should start with age1 and be 62 characters long.",
				});
			}
			if (
				input.enabled &&
				!recipient &&
				!(await recoveryRecipient(destination.destinationId))
			) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						"There is no master key yet. Set one up under Settings > Recovery, or give this destination its own key.",
				});
			}
			await db
				.update(destinations)
				.set({ ageEncryption: input.enabled, ageRecipient: recipient })
				.where(eq(destinations.destinationId, destination.destinationId));
			await audit(ctx, {
				action: "update",
				resourceType: "destination",
				resourceId: destination.destinationId,
				resourceName: destination.name,
				metadata: {
					ageEncryption: input.enabled,
					key: recipient ? "own" : "master",
				},
			});
			return { enabled: input.enabled, ownRecipient: recipient };
		}),

	/** The newest backup file, so the verify dialog knows whether to ask for a key. */
	latestFile: protectedProcedure
		.input(targetInput)
		.query(async ({ input, ctx }) => {
			const target = await resolveTarget(ctx, input, "read");
			try {
				const file = await latestBackupFile(target);
				return file ? { ...file, sealed: isSealedBackup(file.name) } : null;
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	lastResults: protectedProcedure
		.input(targetInput)
		.query(async ({ input, ctx }) => {
			await resolveTarget(ctx, input, "read");
			return lastVerifications({
				backupId: input.backupId,
				volumeBackupId: input.volumeBackupId,
			});
		}),

	/**
	 * Restores the newest backup into a scratch target and records the
	 * result. The key, when one is needed, lives for this request only.
	 */
	verify: protectedProcedure
		.input(
			z.object({
				backupId: z.string().min(1).optional(),
				volumeBackupId: z.string().min(1).optional(),
				decryptionKey: z.string().trim().max(200).optional(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			if (Boolean(input.backupId) === Boolean(input.volumeBackupId)) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Pass either a backupId or a volumeBackupId",
				});
			}
			const target = await resolveTarget(ctx, input, "restore");
			try {
				const outcome = await verifyLatestBackup(target, input.decryptionKey);
				await audit(ctx, {
					action: "run",
					resourceType: target.kind === "backup" ? "backup" : "volumeBackup",
					resourceId: input.backupId ?? input.volumeBackupId,
					metadata: { verify: outcome.passed ? "passed" : "failed" },
				});
				return outcome;
			} catch (error) {
				if (
					error instanceof WrongBackupKey ||
					error instanceof BackupKeyRequired
				) {
					throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
				}
				throw asTrpc(error);
			}
		}),
});
