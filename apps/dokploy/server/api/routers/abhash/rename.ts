import {
	planRename,
	renameService,
} from "@dokploy/server/services/abhash/rename";
import { checkServicePermissionAndAccess } from "@dokploy/server/services/permission";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { createTRPCRouter, protectedProcedure } from "../../trpc";

const target = z.object({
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
	newAppName: z.string().min(1).max(63),
});

const runInput = target.extend({
	updateReferences: z.boolean().default(true),
	keepAlias: z.boolean().default(true),
});

// Renaming stops and recreates the service, so it takes the same rights as
// deleting and recreating it.
const RIGHTS = {
	service: ["create", "delete"],
	deployment: ["create"],
} as const;

export const abhashRenameRouter = createTRPCRouter({
	/** What a rename would do: steps, volumes with sizes, references, downtime. Changes nothing. */
	plan: protectedProcedure.input(target).query(async ({ ctx, input }) => {
		await checkServicePermissionAndAccess(ctx, input.serviceId, {
			service: [...RIGHTS.service],
			deployment: [...RIGHTS.deployment],
		});
		return planRename({
			...input,
			organizationId: ctx.session.activeOrganizationId,
		});
	}),

	/** Runs the rename and returns its log; for the API and coding agents. */
	run: protectedProcedure.input(runInput).mutation(async ({ ctx, input }) => {
		await checkServicePermissionAndAccess(ctx, input.serviceId, {
			service: [...RIGHTS.service],
			deployment: [...RIGHTS.deployment],
		});
		const lines: string[] = [];
		const { updateReferences, keepAlias, ...rest } = input;
		try {
			const result = await renameService(
				{ ...rest, organizationId: ctx.session.activeOrganizationId },
				{ updateReferences, keepAlias },
				(line) => lines.push(line),
			);
			await audit(ctx, {
				action: "update",
				resourceType: "service",
				resourceId: input.serviceId,
				resourceName: result.to,
				metadata: { renamedFrom: result.from },
			});
			return { ok: true as const, ...result, log: lines };
		} catch (error) {
			return {
				ok: false as const,
				error: error instanceof Error ? error.message : String(error),
				log: lines,
			};
		}
	}),

	/** The same rename with a live log, for the dashboard. */
	start: protectedProcedure
		.meta({
			openapi: {
				path: "/rename/start",
				method: "POST",
				override: true,
				enabled: false,
			},
		})
		.input(runInput)
		.subscription(async function* ({ ctx, input, signal }) {
			await checkServicePermissionAndAccess(ctx, input.serviceId, {
				service: [...RIGHTS.service],
				deployment: [...RIGHTS.deployment],
			});
			const queue: string[] = [];
			let done = false;
			const log = (line: string) => queue.push(line);
			const { updateReferences, keepAlias, ...rest } = input;
			renameService(
				{ ...rest, organizationId: ctx.session.activeOrganizationId },
				{ updateReferences, keepAlias },
				log,
			)
				.then(async (result) => {
					await audit(ctx, {
						action: "update",
						resourceType: "service",
						resourceId: input.serviceId,
						resourceName: result.to,
						metadata: { renamedFrom: result.from },
					});
					log("Rename completed");
				})
				.catch((error) => {
					log(
						`Rename failed: ${error instanceof Error ? error.message : String(error)}`,
					);
				})
				.finally(() => {
					done = true;
				});
			while (!done || queue.length > 0) {
				const next = queue.shift();
				if (next !== undefined) yield next;
				else await new Promise((r) => setTimeout(r, 50));
				if (signal?.aborted) return;
			}
		}),
});
