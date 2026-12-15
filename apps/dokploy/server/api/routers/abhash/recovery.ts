import { IS_CLOUD } from "@dokploy/server/constants";
import { db } from "@dokploy/server/db";
import {
	abhashSecretMirror,
	backups,
	deployments,
} from "@dokploy/server/db/schema";
import {
	listRestorableBackups,
	readBundle,
	restoreProgress,
	startRestore,
} from "@dokploy/server/services/abhash/recovery";
import { isAdminPresent } from "@dokploy/server/services/admin";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import {
	adminProcedure,
	createTRPCRouter,
	publicProcedure,
	withRateLimit,
} from "../../trpc";

/**
 * A restore replaces everything, so it is open to two people only: whoever
 * is setting up a server that has no owner yet (the same window in which
 * anyone may create the owner account), and the owner of a running one.
 */
const restoreProcedure = publicProcedure
	.use(withRateLimit(20, 60))
	.use(async ({ ctx, next }) => {
		if (IS_CLOUD) {
			throw new TRPCError({ code: "FORBIDDEN", message: "Not available" });
		}
		if ((await isAdminPresent()) && ctx.user?.role !== "owner") {
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "Only the owner can restore this server from a backup",
			});
		}
		return next();
	});

const bucketInput = z.object({
	provider: z.string().trim().nullable().default(null),
	endpoint: z.string().trim().min(1, "Endpoint is required"),
	region: z.string().trim().default("auto"),
	bucket: z.string().trim().min(1, "Bucket is required"),
	accessKey: z.string().trim().min(1, "Access key is required"),
	secretAccessKey: z.string().trim().min(1, "Secret key is required"),
});

const asTrpc = (error: unknown) =>
	new TRPCError({
		code: "BAD_REQUEST",
		message: error instanceof Error ? error.message : String(error),
	});

export const abhashRecoveryRouter = createTRPCRouter({
	/** For Settings > Recovery: is it set up, and when did it last write. */
	status: adminProcedure.query(async ({ ctx }) => {
		const mirror = await db.query.abhashSecretMirror.findFirst({
			where: and(
				eq(abhashSecretMirror.organizationId, ctx.session.activeOrganizationId),
				isNotNull(abhashSecretMirror.destinationId),
			),
		});
		const selfBackups = await db.query.backups.findMany({
			where: eq(backups.databaseType, "web-server"),
			columns: {
				backupId: true,
				destinationId: true,
				enabled: true,
				schedule: true,
			},
		});
		const last = selfBackups.length
			? await db.query.deployments.findFirst({
					where: inArray(
						deployments.backupId,
						selfBackups.map((b) => b.backupId),
					),
					orderBy: desc(deployments.createdAt),
					columns: { status: true, createdAt: true },
				})
			: undefined;
		const selfBackup =
			selfBackups.find((b) => b.enabled) ?? selfBackups[0] ?? null;
		return {
			selfBackup,
			lastBackup: last ?? null,
			// Bundles go next to backups only when both use the same bucket.
			sameBucket: Boolean(
				mirror?.enabled &&
					selfBackup &&
					mirror.destinationId === selfBackup.destinationId,
			),
		};
	}),

	/** Lets the sign-up page offer a restore only where one is allowed. */
	canRestore: publicProcedure.query(async ({ ctx }) => {
		if (IS_CLOUD) return false;
		return !(await isAdminPresent()) || ctx.user?.role === "owner";
	}),

	listBackups: restoreProcedure
		.input(bucketInput)
		.mutation(async ({ input }) => {
			try {
				return await listRestorableBackups(input);
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	/** Opens the bundle to prove the key fits; only counts come back. */
	checkKey: restoreProcedure
		.input(
			z.object({
				bucket: bucketInput,
				backupPath: z.string().min(1),
				identity: z.string().trim().min(1),
			}),
		)
		.mutation(async ({ input }) => {
			try {
				const { bundle, source } = await readBundle(
					input.bucket,
					input.backupPath,
					input.identity,
				);
				return {
					source,
					createdAt: bundle.createdAt || null,
					dokployUrl: bundle.dokployUrl || null,
					summary: bundle.summary,
					has: {
						vaultKeyring: Boolean(bundle.keys.vaultKeyring),
						databaseKeys: Boolean(bundle.keys.databaseKeys),
						authSecret: Boolean(bundle.keys.authSecret),
					},
				};
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	restore: restoreProcedure
		.input(
			z.object({
				bucket: bucketInput,
				backupPath: z.string().min(1),
				identity: z.string().trim().min(1),
			}),
		)
		.mutation(async ({ input }) => {
			try {
				return await startRestore(input);
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	/** Public on purpose: the restore ends every session, including this one. */
	progress: publicProcedure
		.input(z.object({ restoreId: z.string().min(20) }))
		.query(({ input }) => {
			const run = restoreProgress(input.restoreId);
			if (!run) return null;
			return { status: run.status, lines: run.lines, error: run.error };
		}),
});
