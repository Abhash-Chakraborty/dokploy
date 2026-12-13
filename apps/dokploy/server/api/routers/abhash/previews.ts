import { db } from "@dokploy/server/db";
import { publishedDomains } from "@dokploy/server/services/abhash/mesh/published";
import {
	getPreviewSettings,
	latestPreviews,
	listPreviews,
	previewsForDeployments,
	setPreviewSettings,
} from "@dokploy/server/services/abhash/previews";
import { checkServicePermissionAndAccess } from "@dokploy/server/services/permission";
import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "../../trpc";

type Ctx = Parameters<typeof checkServicePermissionAndAccess>[0];

/** Keeps only the services this member may read deployments of. */
const readable = async (ctx: Ctx, serviceIds: string[]) => {
	const allowed = new Set<string>();
	for (const serviceId of new Set(serviceIds)) {
		try {
			await checkServicePermissionAndAccess(ctx, serviceId, {
				deployment: ["read"],
			});
			allowed.add(serviceId);
		} catch {}
	}
	return allowed;
};

const serviceOf = (row: {
	applicationId: string | null;
	composeId: string | null;
}) => row.applicationId ?? row.composeId ?? "";

export const abhashPreviewsRouter = createTRPCRouter({
	forService: protectedProcedure
		.input(
			z.object({
				serviceId: z.string().min(1),
				type: z.enum(["application", "compose"]),
				limit: z.number().int().min(1).max(20).default(20),
			}),
		)
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.serviceId, {
				deployment: ["read"],
			});
			return listPreviews(
				input.type === "application"
					? { applicationId: input.serviceId }
					: { composeId: input.serviceId },
				input.limit,
			);
		}),

	latest: protectedProcedure
		.input(z.object({ serviceIds: z.array(z.string()).max(500) }))
		.query(async ({ ctx, input }) => {
			const allowed = await readable(ctx, input.serviceIds);
			return latestPreviews([...allowed]);
		}),

	forDeployments: protectedProcedure
		.input(z.object({ deploymentIds: z.array(z.string()).max(200) }))
		.query(async ({ ctx, input }) => {
			const rows = await previewsForDeployments(input.deploymentIds);
			const allowed = await readable(ctx, rows.map(serviceOf).filter(Boolean));
			return rows.filter((row) => allowed.has(serviceOf(row)));
		}),

	settings: protectedProcedure
		.input(z.object({ serviceId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.serviceId, {
				deployment: ["read"],
			});
			return getPreviewSettings(input.serviceId);
		}),

	updateSettings: protectedProcedure
		.input(
			z.object({
				serviceId: z.string().min(1),
				enabled: z.boolean(),
				path: z
					.string()
					.trim()
					.max(300)
					.regex(/^\/[^\s]*$/, "Start with / and leave out spaces"),
				settleMs: z.number().int().min(0).max(15_000),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.serviceId, {
				deployment: ["create"],
			});
			const { serviceId, ...settings } = input;
			return setPreviewSettings(serviceId, settings);
		}),

	/** Domains NetBird's reverse proxy serves from this service, for its Domains tab. */
	published: protectedProcedure
		.input(
			z.object({
				serviceId: z.string().min(1),
				type: z.enum(["application", "compose"]),
			}),
		)
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.serviceId, {
				domain: ["read"],
			});
			const service =
				input.type === "application"
					? await db.query.applications.findFirst({
							where: (table, { eq }) =>
								eq(table.applicationId, input.serviceId),
							columns: { appName: true, serverId: true },
						})
					: await db.query.compose.findFirst({
							where: (table, { eq }) => eq(table.composeId, input.serviceId),
							columns: { appName: true, serverId: true, composeType: true },
						});
			// Containers on other servers are out of this host's Docker's sight.
			if (!service || service.serverId) return [];
			const kind =
				input.type === "application"
					? "application"
					: "composeType" in service && service.composeType === "stack"
						? "stack"
						: "compose";
			return publishedDomains(ctx.session.activeOrganizationId, {
				kind,
				appName: service.appName,
				domains: [],
			});
		}),
});
