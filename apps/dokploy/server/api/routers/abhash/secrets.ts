import {
	previewKeyRotation,
	rotateEncryptionKey,
} from "@dokploy/server/services/abhash/secrets/rotate-key";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import {
	type RevealedEnv,
	revealTarget,
	revealVariables,
} from "@/server/api/utils/reveal-env";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
} from "../../trpc";

export const abhashSecretsRouter = createTRPCRouter({
	reveal: protectedProcedure
		.input(z.object({ target: revealTarget, id: z.string().min(1) }))
		.mutation(
			({ ctx, input }): Promise<RevealedEnv> => revealVariables(ctx, input),
		),

	rotationPreview: adminProcedure.query(() => previewKeyRotation()),

	rotateEncryptionKey: adminProcedure
		.input(z.object({ confirm: z.literal("ROTATE") }))
		.mutation(async ({ ctx }) => {
			if (ctx.user.role !== "owner") {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "Only the organization owner can rotate the encryption key",
				});
			}
			const preview = await previewKeyRotation();
			try {
				const result = await rotateEncryptionKey();
				await audit(ctx, {
					action: "rotate",
					resourceType: "security",
					resourceName: "encryption-key",
					metadata: {
						rewritten: result.rewritten,
						expected: preview.values,
						vaultRewrapped: result.vaultRewrapped,
					},
				});
				return result;
			} catch (error) {
				await audit(ctx, {
					action: "rotate",
					resourceType: "security",
					resourceName: "encryption-key",
					metadata: {
						failed: true,
						error: error instanceof Error ? error.message : String(error),
					},
				});
				throw new TRPCError({
					code: "INTERNAL_SERVER_ERROR",
					message:
						error instanceof Error
							? `Rotation stopped and nothing changed: ${error.message}`
							: "Rotation stopped and nothing changed",
				});
			}
		}),
});
