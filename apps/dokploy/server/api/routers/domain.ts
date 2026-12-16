import {
	createDomain,
	findApplicationById,
	findDomainById,
	findDomainCertificateConflicts,
	findDomainsByApplicationId,
	findDomainsByComposeId,
	findPreviewDeploymentById,
	findServerById,
	findServerInOrganization,
	generateTraefikMeDomain,
	getServerIpCandidates,
	getWebServerSettings,
	manageDomain,
	removeDomain,
	removeDomainById,
	updateDomainById,
	validateDomain,
} from "@dokploy/server";
import {
	dnsAccessFor,
	mayReplaceAsService,
} from "@dokploy/server/services/abhash/dns/domain-access";
import {
	isEdgeForwarded,
	syncEdgeForDomain,
} from "@dokploy/server/services/abhash/edge";
import { ensureDomainDnsRecord } from "@dokploy/server/services/abhash/edge/dns";
import {
	assertDomainAllowed,
	checkServicePermissionAndAccess,
	getDomainRestriction,
	type PermissionCtx,
} from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
	createTRPCRouter,
	protectedProcedure,
	withPermission,
} from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";
import {
	apiCreateDomain,
	apiFindCompose,
	apiFindDomain,
	apiFindOneApplication,
	apiUpdateDomain,
} from "@/server/db/schema";

const dnsRecordOptions = z.object({
	proxied: z.boolean().optional(),
	overwrite: z.boolean().optional(),
});

const dnsRecordFlag = z.object({
	createDnsRecord: z.union([z.boolean(), dnsRecordOptions]).optional(),
});

const createDnsRecordFor = async (
	ctx: PermissionCtx & Parameters<typeof audit>[0],
	domain: {
		domainId: string;
		host: string;
		applicationId?: string | null;
		composeId?: string | null;
	},
	request: true | z.infer<typeof dnsRecordOptions>,
) => {
	const serviceId = domain.applicationId || domain.composeId || null;
	const access = await dnsAccessFor(ctx, serviceId);
	if (!access.create) {
		return {
			ok: false as const,
			warning: "Your role can't change DNS records, so none was created",
		};
	}
	const options = request === true ? {} : request;
	const organizationId = ctx.session.activeOrganizationId;
	const result = await ensureDomainDnsRecord(organizationId, domain, {
		proxied: options.proxied,
		overwrite: options.overwrite === true && access.update,
		mayReplace:
			access.serviceOnly && serviceId
				? (current) =>
						mayReplaceAsService(organizationId, domain.host, serviceId, current)
				: undefined,
	});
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
};

export const domainRouter = createTRPCRouter({
	create: protectedProcedure
		.input(apiCreateDomain.merge(dnsRecordFlag))
		.mutation(async ({ input: { createDnsRecord, ...input }, ctx }) => {
			try {
				if (
					!input.applicationId &&
					!input.composeId &&
					!input.previewDeploymentId
				) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "A target service is required",
					});
				}
				if (input.composeId) {
					await checkServicePermissionAndAccess(ctx, input.composeId, {
						domain: ["create"],
					});
				}
				if (input.applicationId) {
					await checkServicePermissionAndAccess(ctx, input.applicationId, {
						domain: ["create"],
					});
				}
				if (input.previewDeploymentId) {
					const preview = await findPreviewDeploymentById(
						input.previewDeploymentId,
					);
					await checkServicePermissionAndAccess(ctx, preview.applicationId, {
						domain: ["create"],
					});
				}
				assertDomainAllowed(await getDomainRestriction(ctx), input);
				const domain = await createDomain(input);
				await audit(ctx, {
					action: "create",
					resourceType: "domain",
					resourceId: domain.domainId,
					resourceName: domain.host,
				});
				await syncEdgeForDomain(domain);
				return {
					...domain,
					certificateConflicts: await findDomainCertificateConflicts(domain),
					dnsRecord: createDnsRecord
						? await createDnsRecordFor(ctx, domain, createDnsRecord)
						: undefined,
				};
			} catch (error) {
				if (error instanceof TRPCError && error.code === "FORBIDDEN") {
					throw error;
				}
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						error instanceof Error
							? error.message
							: "Error creating the domain",
					cause: error,
				});
			}
		}),
	byApplicationId: protectedProcedure
		.input(apiFindOneApplication)
		.query(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, {
				domain: ["read"],
			});
			return await findDomainsByApplicationId(input.applicationId);
		}),
	byComposeId: protectedProcedure
		.input(apiFindCompose)
		.query(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.composeId, {
				domain: ["read"],
			});
			return await findDomainsByComposeId(input.composeId);
		}),
	generateDomain: withPermission("domain", "create")
		.input(z.object({ appName: z.string(), serverId: z.string().optional() }))
		.mutation(async ({ input, ctx }) => {
			if (input.serverId) {
				await findServerInOrganization(
					input.serverId,
					ctx.session.activeOrganizationId,
				);
			}
			return generateTraefikMeDomain(
				input.appName,
				ctx.user.ownerId,
				input.serverId,
			);
		}),
	restriction: protectedProcedure.query(({ ctx }) => getDomainRestriction(ctx)),
	canGenerateTraefikMeDomains: withPermission("domain", "read")
		.input(z.object({ serverId: z.string() }))
		.query(async ({ input, ctx }) => {
			if (input.serverId) {
				const server = await findServerInOrganization(
					input.serverId,
					ctx.session.activeOrganizationId,
				);
				return server.ipAddress;
			}
			const settings = await getWebServerSettings();
			return settings?.serverIp || "";
		}),

	update: protectedProcedure
		.input(apiUpdateDomain.merge(dnsRecordFlag))
		.mutation(async ({ input: { createDnsRecord, ...input }, ctx }) => {
			const currentDomain = await findDomainById(input.domainId);
			const serviceId = currentDomain.applicationId || currentDomain.composeId;
			if (serviceId) {
				await checkServicePermissionAndAccess(ctx, serviceId, {
					domain: ["create"],
				});
			} else if (currentDomain.previewDeploymentId) {
				const preview = await findPreviewDeploymentById(
					currentDomain.previewDeploymentId,
				);
				await checkServicePermissionAndAccess(ctx, preview.applicationId, {
					domain: ["create"],
				});
			}

			const restriction = await getDomainRestriction(ctx);
			if (restriction) {
				const next = {
					host: input.host ?? currentDomain.host,
					https: input.https ?? currentDomain.https,
				};
				const enabling = input.enabled === true && !currentDomain.enabled;
				if (next.host !== currentDomain.host || enabling) {
					assertDomainAllowed(restriction, next);
				} else if (
					restriction.requireHttps &&
					currentDomain.https &&
					!next.https
				) {
					throw new TRPCError({
						code: "FORBIDDEN",
						message: "Your role requires HTTPS on domains",
					});
				}
			}

			const result = await updateDomainById(input.domainId, input);
			const domain = await findDomainById(input.domainId);
			await audit(ctx, {
				action: "update",
				resourceType: "domain",
				resourceId: domain.domainId,
				resourceName: domain.host,
			});
			if (domain.applicationId) {
				const application = await findApplicationById(domain.applicationId);
				await manageDomain(application, domain);
			} else if (domain.previewDeploymentId) {
				const previewDeployment = await findPreviewDeploymentById(
					domain.previewDeploymentId,
				);
				const application = await findApplicationById(
					previewDeployment.applicationId,
				);
				application.appName = previewDeployment.appName;
				await manageDomain(application, domain);
			}
			await syncEdgeForDomain(domain);
			return {
				...result,
				certificateConflicts: await findDomainCertificateConflicts(domain),
				dnsRecord: createDnsRecord
					? await createDnsRecordFor(ctx, domain, createDnsRecord)
					: undefined,
			};
		}),
	toggleEnable: protectedProcedure
		.input(apiFindDomain)
		.mutation(async ({ input, ctx }) => {
			const currentDomain = await findDomainById(input.domainId);
			const serviceId = currentDomain.applicationId || currentDomain.composeId;
			if (serviceId) {
				await checkServicePermissionAndAccess(ctx, serviceId, {
					domain: ["create"],
				});
			} else if (currentDomain.previewDeploymentId) {
				const preview = await findPreviewDeploymentById(
					currentDomain.previewDeploymentId,
				);
				await checkServicePermissionAndAccess(ctx, preview.applicationId, {
					domain: ["create"],
				});
			}

			if (!currentDomain.enabled) {
				assertDomainAllowed(await getDomainRestriction(ctx), currentDomain);
			}

			const result = await updateDomainById(input.domainId, {
				enabled: !currentDomain.enabled,
			});
			const domain = await findDomainById(input.domainId);
			await audit(ctx, {
				action: "update",
				resourceType: "domain",
				resourceId: domain.domainId,
				resourceName: domain.host,
			});

			// Applications apply instantly through the traefik file provider:
			// manageDomain creates the router when enabled and removes it when
			// disabled. Compose domains are docker labels and only change on the
			// next deployment, so we just persist the flag here.
			if (domain.applicationId) {
				const application = await findApplicationById(domain.applicationId);
				await manageDomain(application, domain);
			} else if (domain.previewDeploymentId) {
				const previewDeployment = await findPreviewDeploymentById(
					domain.previewDeploymentId,
				);
				const application = await findApplicationById(
					previewDeployment.applicationId,
				);
				application.appName = previewDeployment.appName;
				await manageDomain(application, domain);
			}
			await syncEdgeForDomain(domain);

			return {
				...result,
				requiresRedeploy: domain.domainType === "compose",
			};
		}),
	one: protectedProcedure.input(apiFindDomain).query(async ({ input, ctx }) => {
		const domain = await findDomainById(input.domainId);
		const serviceId = domain.applicationId || domain.composeId;
		if (serviceId) {
			await checkServicePermissionAndAccess(ctx, serviceId, {
				domain: ["read"],
			});
		} else if (domain.previewDeploymentId) {
			const preview = await findPreviewDeploymentById(
				domain.previewDeploymentId,
			);
			await checkServicePermissionAndAccess(ctx, preview.applicationId, {
				domain: ["read"],
			});
		}
		return domain;
	}),
	delete: protectedProcedure
		.input(apiFindDomain)
		.mutation(async ({ input, ctx }) => {
			const domain = await findDomainById(input.domainId);
			const serviceId = domain.applicationId || domain.composeId;
			if (serviceId) {
				await checkServicePermissionAndAccess(ctx, serviceId, {
					domain: ["delete"],
				});
			} else if (domain.previewDeploymentId) {
				const preview = await findPreviewDeploymentById(
					domain.previewDeploymentId,
				);
				await checkServicePermissionAndAccess(ctx, preview.applicationId, {
					domain: ["delete"],
				});
			}

			const result = await removeDomainById(input.domainId);
			await audit(ctx, {
				action: "delete",
				resourceType: "domain",
				resourceId: domain.domainId,
				resourceName: domain.host,
			});

			if (domain.applicationId) {
				const application = await findApplicationById(domain.applicationId);
				await removeDomain(application, domain.uniqueConfigKey);
			}
			await syncEdgeForDomain(domain);

			return result;
		}),

	validateDomain: withPermission("domain", "read")
		.input(
			z.object({
				domain: z.string(),
				serverId: z.string().optional(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			if (input.serverId) {
				const server = await findServerById(input.serverId);
				if (server.organizationId !== ctx.session.activeOrganizationId) {
					throw new TRPCError({
						code: "UNAUTHORIZED",
						message: "You are not authorized to access this server",
					});
				}
			}

			// Edge-forwarded domains point at the main server, not their own.
			const expectedIps = await getServerIpCandidates(
				(await isEdgeForwarded(input.serverId)) ? undefined : input.serverId,
			);
			return validateDomain(input.domain, expectedIps);
		}),
});
