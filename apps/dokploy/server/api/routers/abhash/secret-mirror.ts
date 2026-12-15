import { db } from "@dokploy/server/db";
import {
	abhashSecretMirror,
	abhashSecretMirrorItem,
	destinations,
	type VaultProviderConfig,
} from "@dokploy/server/db/schema";
import {
	ageCopyWriter,
	isAgeRecipient,
	mirrorItemCounts,
	mirrorSupported,
	mirrorWriterFor,
	newAgeKeyPair,
	RECOVERY_FOLDER,
	requestMirrorSync,
	runMirrorSync,
} from "@dokploy/server/services/abhash/secret-mirror";
import { findDestinationByIdForOrganization } from "@dokploy/server/services/destination";
import { findVaultProviderInOrganization } from "@dokploy/server/services/vault-provider";
import { TRPCError } from "@trpc/server";
import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { adminProcedure, createTRPCRouter } from "../../trpc";

type Ctx = {
	user: { id: string; role: string };
	session: { activeOrganizationId: string };
};

// The recovery keys open every secret on this instance, the same reach as the
// vault recovery kit, so only the owner may send them anywhere.
const ownerOnly = (ctx: Ctx) => {
	if (ctx.user.role !== "owner") {
		throw new TRPCError({
			code: "FORBIDDEN",
			message:
				"Only the organization owner can change where Dokploy keeps copies",
		});
	}
};

const asTrpc = (error: unknown) =>
	new TRPCError({
		code: "BAD_REQUEST",
		message: error instanceof Error ? error.message : String(error),
	});

const providerInput = z.object({ vaultProviderId: z.string().min(1) });

const loadProvider = async (ctx: Ctx, vaultProviderId: string) => {
	const provider = await findVaultProviderInOrganization(
		vaultProviderId,
		ctx.session.activeOrganizationId,
	);
	return { ...provider, config: provider.config as VaultProviderConfig };
};

const mirrorFor = (vaultProviderId: string) =>
	db.query.abhashSecretMirror.findFirst({
		where: eq(abhashSecretMirror.vaultProviderId, vaultProviderId),
	});

const publicMirror = (mirror: typeof abhashSecretMirror.$inferSelect) => ({
	id: mirror.id,
	target: mirror.target,
	targetName: mirror.targetName,
	enabled: mirror.enabled,
	includeRecovery: mirror.includeRecovery,
	includeSecrets: mirror.includeSecrets,
	lastSyncedAt: mirror.lastSyncedAt,
	lastError: mirror.lastError,
	failingSince: mirror.failingSince,
	nextAttemptAt: mirror.nextAttemptAt,
});

export const abhashSecretMirrorRouter = createTRPCRouter({
	/** Every copy in this organization, for the badges on the provider list. */
	list: adminProcedure.query(async ({ ctx }) => {
		const rows = await db.query.abhashSecretMirror.findMany({
			where: and(
				eq(abhashSecretMirror.organizationId, ctx.session.activeOrganizationId),
				isNotNull(abhashSecretMirror.vaultProviderId),
			),
		});
		return rows.map((row) => ({
			vaultProviderId: row.vaultProviderId,
			...publicMirror(row),
		}));
	}),

	forProvider: adminProcedure
		.input(providerInput)
		.query(async ({ ctx, input }) => {
			const provider = await loadProvider(ctx, input.vaultProviderId);
			const mirror = await mirrorFor(provider.vaultProviderId);
			const needsServiceAccount =
				provider.config.providerType === "onepassword" &&
				provider.config.authType !== "service-account";
			return {
				supported: mirrorSupported(provider.providerType),
				needsServiceAccount,
				isOwner: ctx.user.role === "owner",
				mirror: mirror ? publicMirror(mirror) : null,
				items: mirror ? await mirrorItemCounts(mirror.id) : null,
			};
		}),

	targets: adminProcedure.input(providerInput).query(async ({ ctx, input }) => {
		ownerOnly(ctx);
		const provider = await loadProvider(ctx, input.vaultProviderId);
		const writer = mirrorWriterFor(provider.providerType);
		if (!writer) throw asTrpc(`${provider.providerType} can't keep a copy yet`);
		try {
			return await writer.listTargets(provider.config);
		} catch (error) {
			throw asTrpc(error);
		}
	}),

	save: adminProcedure
		.input(
			providerInput.extend({
				target: z.string().min(1),
				targetName: z.string().max(200).default(""),
				enabled: z.boolean().default(true),
				includeRecovery: z.boolean().default(true),
				includeSecrets: z.boolean().default(true),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			ownerOnly(ctx);
			if (!input.includeRecovery && !input.includeSecrets) {
				throw asTrpc("Pick at least one thing to copy");
			}
			const provider = await loadProvider(ctx, input.vaultProviderId);
			const writer = mirrorWriterFor(provider.providerType);
			if (!writer)
				throw asTrpc(`${provider.providerType} can't keep a copy yet`);
			const existing = await mirrorFor(provider.vaultProviderId);
			if (input.enabled && existing?.target !== input.target) {
				try {
					await writer.testWrite(provider.config, input.target);
				} catch (error) {
					throw asTrpc(error);
				}
			}
			const values = {
				target: input.target,
				targetName: input.targetName,
				enabled: input.enabled,
				includeRecovery: input.includeRecovery,
				includeSecrets: input.includeSecrets,
				updatedAt: new Date(),
				failedAttempts: 0,
				nextAttemptAt: null,
			};
			const [mirror] = existing
				? await db
						.update(abhashSecretMirror)
						.set(values)
						.where(eq(abhashSecretMirror.id, existing.id))
						.returning()
				: await db
						.insert(abhashSecretMirror)
						.values({
							...values,
							organizationId: ctx.session.activeOrganizationId,
							vaultProviderId: provider.vaultProviderId,
							createdBy: ctx.user.id,
						})
						.returning();
			if (!mirror) throw asTrpc("Could not save the copy settings");
			// Items written to the old place stay there; Dokploy starts over in the new one.
			if (existing && existing.target !== input.target) {
				await db
					.delete(abhashSecretMirrorItem)
					.where(eq(abhashSecretMirrorItem.mirrorId, mirror.id));
			}
			if (mirror.enabled) requestMirrorSync(mirror.id, 0);
			await audit(ctx, {
				action: existing ? "update" : "create",
				resourceType: "vaultProvider",
				resourceId: provider.vaultProviderId,
				resourceName: provider.name,
				metadata: {
					copy: true,
					target: input.targetName || input.target,
					enabled: input.enabled,
					includeRecovery: input.includeRecovery,
					includeSecrets: input.includeSecrets,
				},
			});
			return publicMirror(mirror);
		}),

	syncNow: adminProcedure
		.input(providerInput)
		.mutation(async ({ ctx, input }) => {
			ownerOnly(ctx);
			const provider = await loadProvider(ctx, input.vaultProviderId);
			const mirror = await mirrorFor(provider.vaultProviderId);
			if (!mirror?.enabled) throw asTrpc("This provider doesn't keep a copy");
			const result = await runMirrorSync(mirror.id);
			return (
				result ?? {
					written: 0,
					removed: 0,
					unchanged: 0,
					failed: 0,
					busy: true,
				}
			);
		}),

	remove: adminProcedure
		.input(providerInput)
		.mutation(async ({ ctx, input }) => {
			ownerOnly(ctx);
			const provider = await loadProvider(ctx, input.vaultProviderId);
			const mirror = await mirrorFor(provider.vaultProviderId);
			if (!mirror) return true;
			await db
				.delete(abhashSecretMirror)
				.where(eq(abhashSecretMirror.id, mirror.id));
			await audit(ctx, {
				action: "delete",
				resourceType: "vaultProvider",
				resourceId: provider.vaultProviderId,
				resourceName: provider.name,
				metadata: { copy: true, target: mirror.targetName || mirror.target },
			});
			return true;
		}),

	/** The age-encrypted copy in a backup bucket, for Vault → Settings. */
	bucketCopy: adminProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const [buckets, mirror] = await Promise.all([
			db.query.destinations.findMany({
				where: eq(destinations.organizationId, organizationId),
				columns: { destinationId: true, name: true, bucket: true },
			}),
			db.query.abhashSecretMirror.findFirst({
				where: and(
					eq(abhashSecretMirror.organizationId, organizationId),
					isNotNull(abhashSecretMirror.destinationId),
				),
			}),
		]);
		return {
			isOwner: ctx.user.role === "owner",
			folder: RECOVERY_FOLDER,
			destinations: buckets,
			mirror: mirror
				? {
						...publicMirror(mirror),
						destinationId: mirror.destinationId,
						recipient: mirror.ageRecipient,
					}
				: null,
			items: mirror ? await mirrorItemCounts(mirror.id) : null,
		};
	}),

	/**
	 * A fresh key pair. Nothing is saved: the private key leaves the server
	 * once, here, and only the public half comes back with bucketCopySave.
	 */
	newAgeKey: adminProcedure.mutation(async ({ ctx }) => {
		ownerOnly(ctx);
		return newAgeKeyPair();
	}),

	bucketCopySave: adminProcedure
		.input(
			z.object({
				destinationId: z.string().min(1),
				recipient: z.string().trim(),
				enabled: z.boolean().default(true),
				includeRecovery: z.boolean().default(true),
				includeSecrets: z.boolean().default(true),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			ownerOnly(ctx);
			if (!isAgeRecipient(input.recipient)) {
				throw asTrpc("That isn't an age public key (it starts with age1)");
			}
			if (!input.includeRecovery && !input.includeSecrets) {
				throw asTrpc("Pick at least one thing to copy");
			}
			const organizationId = ctx.session.activeOrganizationId;
			const destination = await findDestinationByIdForOrganization(
				input.destinationId,
				organizationId,
			);
			const existing = await db.query.abhashSecretMirror.findFirst({
				where: and(
					eq(abhashSecretMirror.organizationId, organizationId),
					isNotNull(abhashSecretMirror.destinationId),
				),
			});
			const moved =
				!existing ||
				existing.destinationId !== destination.destinationId ||
				existing.ageRecipient !== input.recipient;
			if (input.enabled && moved) {
				try {
					await ageCopyWriter.testWrite(
						{ destination, recipient: input.recipient },
						destination.destinationId,
					);
				} catch (error) {
					throw asTrpc(error);
				}
			}
			const values = {
				destinationId: destination.destinationId,
				ageRecipient: input.recipient,
				target: destination.destinationId,
				targetName: destination.name,
				enabled: input.enabled,
				includeRecovery: input.includeRecovery,
				includeSecrets: input.includeSecrets,
				updatedAt: new Date(),
				failedAttempts: 0,
				nextAttemptAt: null,
			};
			const [mirror] = existing
				? await db
						.update(abhashSecretMirror)
						.set(values)
						.where(eq(abhashSecretMirror.id, existing.id))
						.returning()
				: await db
						.insert(abhashSecretMirror)
						.values({ ...values, organizationId, createdBy: ctx.user.id })
						.returning();
			if (!mirror) throw asTrpc("Could not save the copy settings");
			// A new key or bucket means every object is rewritten; files encrypted
			// to the old key stay where they are until the owner removes them.
			if (existing && moved) {
				await db
					.delete(abhashSecretMirrorItem)
					.where(eq(abhashSecretMirrorItem.mirrorId, mirror.id));
			}
			if (mirror.enabled) requestMirrorSync(mirror.id, 0);
			await audit(ctx, {
				action: existing ? "update" : "create",
				resourceType: "destination",
				resourceId: destination.destinationId,
				resourceName: destination.name,
				metadata: {
					copy: true,
					folder: RECOVERY_FOLDER,
					newKey: Boolean(
						existing && existing.ageRecipient !== input.recipient,
					),
					enabled: input.enabled,
					includeRecovery: input.includeRecovery,
					includeSecrets: input.includeSecrets,
				},
			});
			return publicMirror(mirror);
		}),

	bucketCopySyncNow: adminProcedure.mutation(async ({ ctx }) => {
		ownerOnly(ctx);
		const mirror = await db.query.abhashSecretMirror.findFirst({
			where: and(
				eq(abhashSecretMirror.organizationId, ctx.session.activeOrganizationId),
				isNotNull(abhashSecretMirror.destinationId),
			),
		});
		if (!mirror?.enabled) throw asTrpc("No bucket copy is turned on");
		const result = await runMirrorSync(mirror.id);
		return (
			result ?? { written: 0, removed: 0, unchanged: 0, failed: 0, busy: true }
		);
	}),

	bucketCopyRemove: adminProcedure.mutation(async ({ ctx }) => {
		ownerOnly(ctx);
		const mirror = await db.query.abhashSecretMirror.findFirst({
			where: and(
				eq(abhashSecretMirror.organizationId, ctx.session.activeOrganizationId),
				isNotNull(abhashSecretMirror.destinationId),
			),
		});
		if (!mirror) return true;
		await db
			.delete(abhashSecretMirror)
			.where(eq(abhashSecretMirror.id, mirror.id));
		await audit(ctx, {
			action: "delete",
			resourceType: "destination",
			resourceId: mirror.destinationId ?? mirror.target,
			resourceName: mirror.targetName,
			metadata: { copy: true, folder: RECOVERY_FOLDER },
		});
		return true;
	}),
});
