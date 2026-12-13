import { db } from "@dokploy/server/db";
import {
	abhashMeshProvider,
	abhashServerMesh,
	abhashServerMeta,
	DEFAULT_MESH_SETTINGS,
	server,
} from "@dokploy/server/db/schema";
import { enqueueJobForActor } from "@dokploy/server/services/abhash/agents";
import {
	getEdgeServerIds,
	syncEdgeForServer,
} from "@dokploy/server/services/abhash/edge";
import {
	activeProviders,
	assertSafeBaseUrl,
	checkLeave,
	clientFor,
	detectMesh,
	findProvider,
	headscalePolicySnippet,
	isInterfaceName,
	listProviders,
	meshInterface,
	meshOrgSettings,
	saveMeshOrgSettings,
	setActiveProvider,
	setPreferredProvider,
	setProviderActive,
	syncOneNetwork,
	syncPeers,
	TAILSCALE_API_URL,
	validateMeshRange,
} from "@dokploy/server/services/abhash/mesh";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { adminProcedure, createTRPCRouter } from "../../trpc";

/**
 * Forwarded services point the main Traefik at a server's preferred-network
 * address, so they are rewritten when the preferred network changes. Only
 * Traefik files change; no server leaves a network.
 */
const refreshEdgeTargets = async (organizationId: string) => {
	const ids = await getEdgeServerIds().catch(() => [] as string[]);
	if (ids.length === 0) return;
	const rows = await db.query.server.findMany({
		where: and(
			eq(server.organizationId, organizationId),
			inArray(server.serverId, ids),
		),
		columns: { serverId: true },
	});
	for (const row of rows) {
		await syncEdgeForServer(row.serverId).catch((error) =>
			console.error("[mesh] edge routes:", error),
		);
	}
};

const asTrpc = (error: unknown) =>
	new TRPCError({
		code: "BAD_REQUEST",
		message: error instanceof Error ? error.message : String(error),
	});

const settingsInput = z.object({
	groupPrefix: z
		.string()
		.trim()
		.min(2)
		.max(20)
		.regex(/^[a-z0-9-]+$/, "Lowercase letters, numbers and hyphens"),
	manageDns: z.boolean(),
	sshPort: z.number().int().min(1).max(65535),
	swarmOverMesh: z.boolean(),
	rosenpass: z.boolean().optional(),
	/** Headscale only; NetBird's is read from its API, Tailscale's is fixed. */
	networkRange: z
		.string()
		.trim()
		.refine(
			(value) => !!validateMeshRange(value),
			"A private range of /28 or wider, like 100.64.0.0/10",
		)
		.optional(),
	/**
	 * The interface this network's traffic arrives on. Empty resets it to
	 * the client's default; left out keeps what is stored.
	 */
	interfaceName: z
		.string()
		.trim()
		.refine(
			(value) => value === "" || isInterfaceName(value),
			"An interface name: up to 15 letters, digits, dots, dashes or underscores",
		)
		.optional(),
});

/**
 * The network a join or leave is for: the one named, which has to be an
 * active network of this organization, or the preferred one. Resolved here
 * so the job always carries the network it acts on.
 */
const targetNetwork = async (organizationId: string, providerId?: string) => {
	const actives = await activeProviders(organizationId);
	const provider = providerId
		? actives.find((row) => row.id === providerId)
		: actives[0];
	if (!provider) {
		throw new TRPCError({
			code: "PRECONDITION_FAILED",
			message: providerId
				? "That network is not active"
				: "Turn on a mesh provider first",
		});
	}
	return provider;
};

const ownServer = async (organizationId: string, serverId: string) => {
	const row = await db.query.server.findFirst({
		where: and(
			eq(server.serverId, serverId),
			eq(server.organizationId, organizationId),
		),
		columns: { serverId: true, name: true },
	});
	if (!row)
		throw new TRPCError({ code: "NOT_FOUND", message: "Server not found" });
	return row;
};

export const abhashMeshRouter = createTRPCRouter({
	list: adminProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const providers = await listProviders(organizationId);
		const settings = await meshOrgSettings(organizationId);
		const peers = providers.length
			? await db.query.abhashServerMesh.findMany({
					where: inArray(
						abhashServerMesh.providerId,
						providers.map((row) => row.id),
					),
				})
			: [];
		const servers = await db.query.server.findMany({
			where: eq(server.organizationId, organizationId),
			columns: { serverId: true, name: true, ipAddress: true },
		});
		const metas = await db.query.abhashServerMeta.findMany({
			where: eq(abhashServerMeta.organizationId, organizationId),
			columns: { serverId: true, connectVia: true, connectPath: true },
		});
		// Preferred network first, so "mesh" is what single-network pages show.
		const rank = (providerId: string) => {
			const provider = providers.find((row) => row.id === providerId);
			if (!provider) return 9;
			return provider.active ? (provider.preferred ? 0 : 1) : 2;
		};
		const isActive = (providerId: string) =>
			providers.some((row) => row.id === providerId && row.active);
		const preferredId = providers
			.filter((row) => row.active)
			.sort((a, b) => Number(b.preferred) - Number(a.preferred))[0]?.id;
		return {
			providers: providers.map((row) => ({
				...row,
				// The interface firewall rules match with several networks.
				interface: meshInterface(row),
			})),
			settings,
			servers: servers.map((row) => {
				const networks = peers
					.filter((peer) => peer.serverId === row.serverId)
					.sort((a, b) => rank(a.providerId) - rank(b.providerId));
				const meta = metas.find((entry) => entry.serverId === row.serverId);
				const connectVia = meta?.connectVia ?? "public";
				return {
					...row,
					// The membership in the preferred network, which single-network
					// pages show and join or leave.
					mesh: preferredId
						? (networks.find((peer) => peer.providerId === preferredId) ?? null)
						: (networks[0] ?? null),
					networks,
					connectVia,
					// The network Dokploy normally connects over, from this
					// server's own memberships.
					via:
						connectVia === "mesh"
							? (networks.find(
									(peer) => peer.meshIp && isActive(peer.providerId),
								)?.providerId ?? null)
							: null,
					connectPath: meta?.connectPath ?? null,
				};
			}),
		};
	}),

	/** The organization's switches: several networks, and public fallback. */
	saveSettings: adminProcedure
		.input(
			z.object({
				multiNetwork: z.boolean().optional(),
				publicFallback: z.boolean().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const next = await saveMeshOrgSettings(organizationId, input).catch(
				(error) => {
					throw asTrpc(error);
				},
			);
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceName: "secure network settings",
				metadata: next,
			});
			return next;
		}),

	/** Turns one network on or off; needs the multi-network switch for a second. */
	setNetworkActive: adminProcedure
		.input(z.object({ id: z.string(), active: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const rows = await setProviderActive(
				organizationId,
				input.id,
				input.active,
			).catch((error) => {
				throw asTrpc(error);
			});
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceId: input.id,
				resourceName: `mesh network ${input.active ? "on" : "off"}`,
				metadata: { providerId: input.id, active: input.active },
			});
			await refreshEdgeTargets(organizationId);
			return rows;
		}),

	/** The network Dokploy connects over first. */
	setPreferred: adminProcedure
		.input(z.object({ id: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const rows = await setPreferredProvider(organizationId, input.id).catch(
				(error) => {
					throw asTrpc(error);
				},
			);
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceId: input.id,
				resourceName: "preferred mesh network",
				metadata: { providerId: input.id },
			});
			await refreshEdgeTargets(organizationId);
			return rows;
		}),

	/**
	 * Reads the mesh client on each server directly. A fleet already joined by
	 * hand has no provider record here, so the provider API cannot see it.
	 */
	detect: adminProcedure.query(async ({ ctx }) =>
		detectMesh(ctx.session.activeOrganizationId),
	),

	save: adminProcedure
		.input(
			z.object({
				id: z.string().optional(),
				kind: z.enum(["netbird", "headscale", "tailscale"]),
				name: z.string().trim().min(1).max(60),
				baseUrl: z.string().trim().url(),
				tokenRef: z
					.string()
					.trim()
					.regex(
						/^\$\{\{secret\.[A-Z][A-Z0-9_]*\}\}$/,
						"Point this at a vault secret, e.g. ${{secret.NETBIRD_TOKEN}}",
					),
				settings: settingsInput.default(DEFAULT_MESH_SETTINGS),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const { id, ...rest } = input;
			const values = {
				...rest,
				baseUrl: rest.kind === "tailscale" ? TAILSCALE_API_URL : rest.baseUrl,
			};
			try {
				assertSafeBaseUrl(values.baseUrl);
			} catch (error) {
				throw asTrpc(error);
			}
			if (id) {
				// Values Dokploy cached during sync stay; only what the form
				// holds changes.
				const current = await findProvider(organizationId, id).catch(
					(error) => {
						throw asTrpc(error);
					},
				);
				const cached = { ...current.settings };
				if (current.baseUrl !== values.baseUrl || current.kind !== rest.kind) {
					// A different endpoint: what was read from the old one is void.
					delete cached.networkRange;
					delete cached.controlPeerIp;
				}
				values.settings = {
					...cached,
					...values.settings,
					...(rest.kind === "headscale"
						? { networkRange: values.settings.networkRange }
						: {}),
				};
			}
			// An empty interface name means the client's default.
			if (values.settings.interfaceName === "") {
				const { interfaceName: _default, ...without } = values.settings;
				values.settings = without;
			}
			const [row] = id
				? await db
						.update(abhashMeshProvider)
						.set(values)
						.where(
							and(
								eq(abhashMeshProvider.id, id),
								eq(abhashMeshProvider.organizationId, organizationId),
							),
						)
						.returning()
				: await db
						.insert(abhashMeshProvider)
						.values({ ...values, organizationId, createdBy: ctx.user.id })
						.returning();
			if (!row) throw new TRPCError({ code: "NOT_FOUND" });
			await audit(ctx, {
				action: id ? "update" : "create",
				resourceType: "security",
				resourceId: row.id,
				resourceName: `mesh ${row.name}`,
				metadata: { kind: row.kind, baseUrl: row.baseUrl },
			});
			return row;
		}),

	remove: adminProcedure
		.input(z.object({ id: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const provider = await findProvider(organizationId, input.id).catch(
				(error) => {
					throw asTrpc(error);
				},
			);
			if (provider.active) {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: "Make another provider active first, or deactivate this one",
				});
			}
			await db
				.delete(abhashMeshProvider)
				.where(eq(abhashMeshProvider.id, provider.id));
			await audit(ctx, {
				action: "delete",
				resourceType: "security",
				resourceId: provider.id,
				resourceName: `mesh ${provider.name}`,
			});
			return true;
		}),

	/** Only one provider can be active, so this is also how you switch. */
	setActive: adminProcedure
		.input(z.object({ id: z.string().nullable() }))
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			if (input.id) await findProvider(organizationId, input.id);
			const active = await setActiveProvider(organizationId, input.id);
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceName: "active mesh provider",
				metadata: { providerId: input.id },
			});
			return active ?? null;
		}),

	test: adminProcedure
		.input(z.object({ id: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const provider = await findProvider(
				ctx.session.activeOrganizationId,
				input.id,
			);
			try {
				const client = await clientFor(provider);
				return await client.test();
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	/** What Dokploy would create in the mesh, before it creates anything. */
	plan: adminProcedure
		.input(z.object({ id: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const provider = await findProvider(
				ctx.session.activeOrganizationId,
				input.id,
			);
			try {
				const client = await clientFor(provider);
				const plan = await client.ensurePolicy(true);
				return {
					plan,
					snippet:
						provider.kind === "headscale"
							? headscalePolicySnippet(
									provider.settings.groupPrefix,
									provider.settings.sshPort,
									provider.settings.swarmOverMesh,
								)
							: null,
				};
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	/** Every active network, or only the one named. */
	sync: adminProcedure
		.input(z.object({ providerId: z.string().optional() }).optional())
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			try {
				if (input?.providerId) {
					return await syncOneNetwork(
						await findProvider(organizationId, input.providerId),
					);
				}
				return await syncPeers(organizationId);
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	/**
	 * Whether a server can leave a network without cutting Dokploy off, and
	 * whether it needs a confirmation. The leave job checks it again.
	 */
	leaveCheck: adminProcedure
		.input(z.object({ serverId: z.string(), providerId: z.string() }))
		.query(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			await ownServer(organizationId, input.serverId);
			const provider = await targetNetwork(organizationId, input.providerId);
			return checkLeave({
				organizationId,
				serverId: input.serverId,
				providerId: provider.id,
			});
		}),

	join: adminProcedure
		.input(
			z.object({
				serverId: z.string(),
				useForSsh: z.boolean().default(true),
				/** Which network; the preferred one when left out. */
				providerId: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const target = await ownServer(organizationId, input.serverId);
			const network = await targetNetwork(organizationId, input.providerId);
			try {
				const queued = await enqueueJobForActor(
					"mesh.join",
					{ organizationId, ...input, providerId: network.id },
					{
						actor: ctx.actor ?? {
							type: "user",
							id: ctx.user.id,
							name: ctx.user.email,
						},
						organizationId,
					},
				);
				await audit(ctx, {
					action: "run",
					resourceType: "server",
					resourceId: input.serverId,
					resourceName: `mesh join ${target.name}`,
					metadata: { approval: !!queued.approval, providerId: network.id },
				});
				return {
					jobId: queued.job?.id ?? null,
					approvalId: queued.approval?.id ?? null,
				};
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	leave: adminProcedure
		.input(
			z.object({
				serverId: z.string(),
				providerId: z.string().optional(),
				/** Leave the network Dokploy connects over right now. */
				confirm: z.boolean().default(false),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const target = await ownServer(organizationId, input.serverId);
			const network = await targetNetwork(organizationId, input.providerId);
			const check = await checkLeave({
				organizationId,
				serverId: input.serverId,
				providerId: network.id,
			});
			if (!check.allowed || (check.needsConfirm && !input.confirm)) {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: check.reason ?? "Leaving is refused",
				});
			}
			try {
				const queued = await enqueueJobForActor(
					"mesh.leave",
					{
						organizationId,
						serverId: input.serverId,
						providerId: network.id,
						confirm: input.confirm,
					},
					{
						actor: ctx.actor ?? {
							type: "user",
							id: ctx.user.id,
							name: ctx.user.email,
						},
						organizationId,
					},
				);
				await audit(ctx, {
					action: "run",
					resourceType: "server",
					resourceId: input.serverId,
					resourceName: `mesh leave ${target.name}`,
					metadata: { providerId: network.id, confirm: input.confirm },
				});
				return {
					jobId: queued.job?.id ?? null,
					approvalId: queued.approval?.id ?? null,
				};
			} catch (error) {
				throw asTrpc(error);
			}
		}),
});
