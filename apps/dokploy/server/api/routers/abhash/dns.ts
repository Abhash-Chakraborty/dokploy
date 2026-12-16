import {
	findDomainById,
	findPreviewDeploymentById,
	findServerInOrganization,
} from "@dokploy/server";
import { db } from "@dokploy/server/db";
import { server } from "@dokploy/server/db/schema";
import {
	checkCloudflareToken,
	connectCloudflare,
} from "@dokploy/server/services/abhash/dns/cloudflare-connect";
import {
	dnsAccessFor,
	mayReplaceAsService,
} from "@dokploy/server/services/abhash/dns/domain-access";
import { getHostDnsStatus } from "@dokploy/server/services/abhash/dns/host-status";
import {
	dnsTargetFor,
	localPublicTarget,
	serverPublicAddress,
	unknownTargetMessage,
} from "@dokploy/server/services/abhash/dns/server-address";
import {
	ensureDomainDnsRecord,
	removeDomainDnsRecord,
	serviceServerId,
} from "@dokploy/server/services/abhash/edge/dns";
import { maskDnsProviderConfig } from "@dokploy/server/services/dns-provider";
import {
	checkServicePermissionAndAccess,
	type PermissionCtx,
} from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
	createTRPCRouter,
	protectedProcedure,
	requireSensitiveVerification,
	withPermission,
} from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";

const domainTarget = async (ctx: PermissionCtx, domainId: string) => {
	const domain = await findDomainById(domainId);
	let applicationId = domain.applicationId;
	if (!applicationId && domain.previewDeploymentId) {
		applicationId = (
			await findPreviewDeploymentById(domain.previewDeploymentId)
		).applicationId;
	}
	const serviceId = applicationId || domain.composeId;
	if (serviceId) {
		await checkServicePermissionAndAccess(ctx, serviceId, {
			domain: ["read"],
		});
	}
	return {
		domain,
		applicationId,
		serviceId: serviceId ?? null,
		serverId: await serviceServerId({
			applicationId,
			composeId: domain.composeId,
		}),
	};
};

const tokenInput = z.object({ apiToken: z.string().trim().min(1).max(512) });

export const abhashDnsRouter = createTRPCRouter({
	/** Zone, record state and nameservers for a host typed into a domain form. */
	hostStatus: protectedProcedure
		.input(
			z.object({
				host: z.string().max(253),
				applicationId: z.string().optional(),
				composeId: z.string().optional(),
				serverId: z.string().nullable().optional(),
			}),
		)
		.query(async ({ ctx, input }) => {
			let serverId = input.serverId ?? null;
			const serviceId = input.applicationId || input.composeId;
			if (serviceId) {
				await checkServicePermissionAndAccess(ctx, serviceId, {
					domain: ["read"],
				});
				serverId = await serviceServerId(input);
			} else if (serverId) {
				await findServerInOrganization(
					serverId,
					ctx.session.activeOrganizationId,
				);
			}
			const access = await dnsAccessFor(ctx, serviceId);
			const status = await getHostDnsStatus(
				ctx.session.activeOrganizationId,
				input.host,
				serverId,
				{ withRecords: access.read },
			);
			return status && { ...status, access };
		}),

	/**
	 * Where a service's public DNS should point. Never a private or mesh
	 * address: when no public one is known, `message` says how to set it.
	 */
	serviceTarget: protectedProcedure
		.input(
			z.object({
				applicationId: z.string().optional(),
				composeId: z.string().optional(),
			}),
		)
		.query(async ({ ctx, input }) => {
			const serviceId = input.applicationId || input.composeId;
			if (!serviceId) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "An application or compose service is required",
				});
			}
			await checkServicePermissionAndAccess(ctx, serviceId, {
				domain: ["read"],
			});
			const target = await dnsTargetFor(
				await serviceServerId(input),
				ctx.session.activeOrganizationId,
			);
			return {
				...target,
				message: target.ipv4 ? null : unknownTargetMessage(target),
			};
		}),

	/** Public addresses to offer when someone types a record by hand. */
	publicTargets: withPermission("dnsProvider", "read").query(
		async ({ ctx }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const servers = await db.query.server.findMany({
				where: eq(server.organizationId, organizationId),
				columns: { serverId: true, name: true },
			});
			const main = await localPublicTarget(organizationId);
			const rows = await Promise.all(
				servers.map(async (row) => ({
					label: row.name,
					target: await serverPublicAddress(row.serverId, {
						detectIfUnknown: false,
					}).catch(() => null),
				})),
			);
			return [{ label: "This Dokploy server", target: main }, ...rows].flatMap(
				({ label, target }) =>
					[target?.ipv4, target?.ipv6]
						.filter((ip): ip is string => !!ip)
						.map((ip) => ({ ip, label })),
			);
		},
	),

	domainStatus: protectedProcedure
		.input(z.object({ domainId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const { domain, serverId, serviceId } = await domainTarget(
				ctx,
				input.domainId,
			);
			const access = await dnsAccessFor(ctx, serviceId);
			const status = await getHostDnsStatus(
				ctx.session.activeOrganizationId,
				domain.host,
				serverId,
				{ withRecords: access.read },
			);
			return status && { ...status, access };
		}),

	fixDomain: protectedProcedure
		.input(
			z.object({
				domainId: z.string().min(1),
				overwrite: z.boolean().optional(),
				proxied: z.boolean().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { domain, applicationId, serviceId } = await domainTarget(
				ctx,
				input.domainId,
			);
			const access = await dnsAccessFor(ctx, serviceId);
			if (!access.create) {
				return {
					ok: false as const,
					warning: "Your role can't change DNS records",
				};
			}
			const organizationId = ctx.session.activeOrganizationId;
			const result = await ensureDomainDnsRecord(
				organizationId,
				{ host: domain.host, applicationId, composeId: domain.composeId },
				{
					proxied: input.proxied,
					overwrite: input.overwrite === true && access.update,
					mayReplace:
						access.serviceOnly && serviceId
							? (current) =>
									mayReplaceAsService(
										organizationId,
										domain.host,
										serviceId,
										current,
									)
							: undefined,
				},
			);
			if (result.ok && result.changed) {
				await audit(ctx, {
					action: "update",
					resourceType: "dnsProvider",
					resourceId: domain.domainId,
					resourceName: domain.host,
					metadata: { zone: result.zone, ip: result.ip },
				});
			}
			return result;
		}),

	/** Removes the record that points a domain's host at its server, and nothing else. */
	removeDomainRecord: protectedProcedure
		.input(z.object({ domainId: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const { domain, applicationId, serviceId } = await domainTarget(
				ctx,
				input.domainId,
			);
			const access = await dnsAccessFor(ctx, serviceId);
			if (!access.delete) {
				return {
					ok: false as const,
					warning: "Your role can't remove DNS records",
				};
			}
			const result = await removeDomainDnsRecord(
				ctx.session.activeOrganizationId,
				{ host: domain.host, applicationId, composeId: domain.composeId },
			);
			if (result.ok) {
				await audit(ctx, {
					action: "delete",
					resourceType: "dnsProvider",
					resourceId: domain.domainId,
					resourceName: domain.host,
					metadata: { zone: result.zone, removed: result.removed },
				});
			}
			return result;
		}),

	checkCloudflareToken: withPermission("dnsProvider", "create")
		.input(tokenInput)
		.mutation(({ input }) => checkCloudflareToken(input.apiToken)),

	connectCloudflare: withPermission("dnsProvider", "create")
		.use(requireSensitiveVerification)
		.input(
			tokenInput.extend({
				name: z
					.string()
					.max(64)
					.regex(/^[a-zA-Z0-9_-]*$/)
					.optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { provider, check } = await connectCloudflare(
				ctx.session.activeOrganizationId,
				input.apiToken,
				input.name,
			);
			await audit(ctx, {
				action: "create",
				resourceType: "dnsProvider",
				resourceId: provider.dnsProviderId,
				resourceName: provider.name,
			});
			return {
				provider: {
					...provider,
					config: maskDnsProviderConfig(provider.config),
				},
				zoneCount: check.zoneCount,
			};
		}),
});
