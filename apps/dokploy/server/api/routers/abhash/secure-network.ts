import { db } from "@dokploy/server/db";
import {
	abhashMeshProvider,
	DEFAULT_MESH_SETTINGS,
	server,
} from "@dokploy/server/db/schema";
import {
	activeProvider,
	activeProviders,
	clientFor,
	diffLines,
	elementLines,
	findPolicyVersion,
	isDokployGrant,
	latestVersion,
	listPolicyVersions,
	MESH_CAPABILITIES,
	MeshNotOffered,
	type MeshProvider,
	type MeshRoute,
	memberLines,
	meshOrgSettings,
	openPolicyPullRequest,
	PolicyRejected,
	type ProviderRow,
	readPolicyDocument,
	applyPolicy as runApply,
	previewPolicy as runPreview,
	setPolicyRepo,
	type TsGrant,
} from "@dokploy/server/services/abhash/mesh";
import { meshAdvisories } from "@dokploy/server/services/abhash/mesh/advisories";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { adminProcedure, createTRPCRouter } from "../../trpc";

type Ctx = {
	session: { activeOrganizationId: string };
	/** The network the page is looking at; the preferred one when unset. */
	networkId?: string;
};

const asTrpc = (error: unknown) => {
	if (error instanceof TRPCError) return error;
	if (error instanceof MeshNotOffered) {
		return new TRPCError({
			code: "METHOD_NOT_SUPPORTED",
			message: error.message,
		});
	}
	if (error instanceof PolicyRejected) {
		return new TRPCError({
			code: error.stale ? "CONFLICT" : "BAD_REQUEST",
			message: error.message,
		});
	}
	return new TRPCError({
		code: "BAD_REQUEST",
		message: error instanceof Error ? error.message : String(error),
	});
};

/**
 * The network a request is about: the one named, which has to be an active
 * network of this organization, or the preferred one as before. Its policy
 * file, history and repository link are its own.
 */
const networkOf = async (ctx: Ctx) => {
	if (!ctx.networkId) return activeProvider(ctx.session.activeOrganizationId);
	const row = (await activeProviders(ctx.session.activeOrganizationId)).find(
		(entry) => entry.id === ctx.networkId,
	);
	if (!row) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "That network is not active",
		});
	}
	return row;
};

const load = async (ctx: Ctx) => {
	const row = await networkOf(ctx);
	if (!row) {
		throw new TRPCError({
			code: "PRECONDITION_FAILED",
			message: "Turn on a mesh provider first",
		});
	}
	try {
		return { row, client: await clientFor(row) };
	} catch (error) {
		throw asTrpc(error);
	}
};

const prefixOf = (row: ProviderRow) =>
	row.settings.groupPrefix || DEFAULT_MESH_SETTINGS.groupPrefix;

/** A list the provider may not have: "not offered" is an answer, not an error. */
const listOf = async <T>(run: (() => Promise<T[]>) | undefined) => {
	if (!run) return { offered: false, items: [] as T[] };
	try {
		return { offered: true, items: await run() };
	} catch (error) {
		if (error instanceof MeshNotOffered)
			return { offered: false, items: [] as T[] };
		throw asTrpc(error);
	}
};

const need = <K extends keyof MeshProvider>(client: MeshProvider, key: K) => {
	const method = client[key];
	if (typeof method !== "function") {
		throw new TRPCError({
			code: "METHOD_NOT_SUPPORTED",
			message: "This provider doesn't offer that",
		});
	}
	return (method as (...args: unknown[]) => unknown).bind(
		client,
	) as NonNullable<MeshProvider[K]>;
};

const run = async <T>(work: () => Promise<T>) => {
	try {
		return await work();
	} catch (error) {
		throw asTrpc(error);
	}
};

const actorName = (ctx: { user: { email: string } }) => ctx.user.email;

/** Lines of the policy file that belong to Dokploy, for the editor's markers. */
const ownedLines = (row: ProviderRow, format: string, content: string) => {
	const prefix = prefixOf(row);
	try {
		if (format === "hujson") {
			return [
				...memberLines(content, "tagOwners")
					.filter((entry) => entry.key.startsWith(`tag:${prefix}-`))
					.map(({ from, to }) => ({ from, to })),
				...elementLines(content, "grants")
					.filter((entry) => isDokployGrant(prefix, entry.value as TsGrant))
					.map(({ from, to }) => ({ from, to })),
			];
		}
	} catch {
		return [];
	}
	return content
		.split("\n")
		.flatMap((line, index) =>
			line.includes(`"name": "${prefix}-`)
				? [{ from: index + 1, to: index + 1 }]
				: [],
		);
};

const githubOf = async (organizationId: string, githubId: string) => {
	const row = await db.query.github.findFirst({
		where: (table, { eq: is }) => is(table.githubId, githubId),
		with: { gitProvider: true },
	});
	if (!row || row.gitProvider.organizationId !== organizationId) {
		throw new TRPCError({ code: "NOT_FOUND", message: "GitHub not found" });
	}
	return row;
};

/**
 * Every procedure of the Network page takes an optional providerId. Left
 * out it is the preferred network, so existing callers see what they did.
 */
const networkField = { providerId: z.string().min(1).optional() };

/**
 * A procedure on one network: the one named by providerId, or the preferred
 * one. Procedures without an input of their own take { providerId } alone.
 */
const networkProcedure = adminProcedure
	.input(z.object(networkField).optional())
	.use(({ input, next }) => next({ ctx: { networkId: input?.providerId } }));

/**
 * The same for a procedure with its own input. providerId goes into that
 * object rather than a second chained input, which the OpenAPI generator
 * can't merge.
 */
const networkWith = <Shape extends z.ZodRawShape>(schema: z.ZodObject<Shape>) =>
	adminProcedure.input(schema.extend(networkField)).use(({ input, next }) =>
		next({
			ctx: { networkId: (input as { providerId?: string }).providerId },
		}),
	);

const routeInput = z.object({
	id: z.string(),
	network: z.string(),
	enabled: z.boolean(),
	deviceId: z.string().optional(),
	exitNode: z.boolean(),
	pending: z.boolean(),
});

const repoLinkInput = z.object({
	githubId: z.string(),
	owner: z.string().trim().min(1),
	repo: z.string().trim().min(1),
	branch: z.string().trim().min(1),
	path: z
		.string()
		.trim()
		.min(1)
		.regex(/^[^/].*[^/]$/, "A file path inside the repository"),
	pullRequests: z.boolean(),
});

export const abhashSecureNetworkRouter = createTRPCRouter({
	overview: networkProcedure.query(async ({ ctx }) => {
		const row = await networkOf(ctx);
		if (!row) return null;
		const [actives, settings] = await Promise.all([
			activeProviders(ctx.session.activeOrganizationId),
			meshOrgSettings(ctx.session.activeOrganizationId),
		]);
		let capabilities = Object.fromEntries(
			MESH_CAPABILITIES.map((key) => [key, false]),
		) as Record<(typeof MESH_CAPABILITIES)[number], boolean>;
		let error: string | null = null;
		try {
			capabilities = (await clientFor(row)).capabilities();
		} catch (failure) {
			error = failure instanceof Error ? failure.message : String(failure);
		}
		const last = await latestVersion(row.id);
		const [meshRows, serverRows] = await Promise.all([
			db.query.abhashServerMesh.findMany({
				where: (table, { eq: is }) => is(table.providerId, row.id),
			}),
			db.query.server.findMany({
				where: eq(server.organizationId, ctx.session.activeOrganizationId),
				columns: { serverId: true, name: true },
			}),
		]);
		const servers = meshRows.flatMap((entry) => {
			const match = serverRows.find((item) => item.serverId === entry.serverId);
			return match ? [{ ...entry, server: match }] : [];
		});
		return {
			provider: {
				id: row.id,
				name: row.name,
				kind: row.kind,
				prefix: prefixOf(row),
				sshPort: row.settings.sshPort,
				lastSyncAt: row.lastSyncAt,
				lastSyncError: row.lastSyncError,
				controlPeerId: row.controlPeerId,
				policyRepo: row.policyRepo,
			},
			capabilities,
			error,
			lastChange: last
				? { source: last.source, at: last.createdAt, actor: last.actor }
				: null,
			servers: servers.map((entry) => ({
				peerId: entry.peerId,
				serverId: entry.serverId,
				name: entry.server.name,
			})),
			// The networks the page can switch between, preferred first.
			networks: settings.multiNetwork
				? actives.map((entry) => ({
						id: entry.id,
						name: entry.name,
						kind: entry.kind,
						preferred: entry.preferred,
					}))
				: [],
		};
	}),

	advisories: networkProcedure.query(async ({ ctx }) => {
		const { row, client } = await load(ctx);
		const read = async <T>(work?: () => Promise<T[]>) => {
			if (!work) return null;
			try {
				return await work();
			} catch {
				return null;
			}
		};
		const [devices, rules, routes, keys, meshRows] = await Promise.all([
			read(client.listDevices?.bind(client)),
			read(client.listRules?.bind(client)),
			read(client.listRoutes?.bind(client)),
			read(client.listKeys?.bind(client)),
			db.query.abhashServerMesh.findMany({
				where: (table, { eq: is }) => is(table.providerId, row.id),
				columns: { peerId: true },
			}),
		]);
		return meshAdvisories({
			devices,
			rules,
			routes,
			keys,
			serverPeerIds: meshRows.flatMap((entry) =>
				entry.peerId ? [entry.peerId] : [],
			),
			controlPeerId: row.controlPeerId,
		});
	}),

	devices: networkProcedure.query(async ({ ctx }) => {
		const { client } = await load(ctx);
		return listOf(client.listDevices?.bind(client));
	}),

	renameDevice: networkWith(
		z.object({ id: z.string(), name: z.string().trim().min(1).max(63) }),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		await run(() => need(client, "renameDevice")(input.id, input.name));
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: input.id,
			resourceName: `mesh device ${input.name}`,
			metadata: { provider: row.name },
		});
		return true;
	}),

	approveDevice: networkWith(
		z.object({ id: z.string(), name: z.string().optional() }),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		await run(() => need(client, "approveDevice")(input.id));
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: input.id,
			resourceName: `approve mesh device ${input.name ?? input.id}`,
			metadata: { provider: row.name },
		});
		return true;
	}),

	setDeviceExpiry: networkWith(
		z.object({ id: z.string(), disabled: z.boolean() }),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		await run(() => need(client, "setKeyExpiry")(input.id, input.disabled));
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: input.id,
			resourceName: `mesh device key expiry ${input.disabled ? "off" : "on"}`,
			metadata: { provider: row.name },
		});
		return true;
	}),

	setDeviceGroups: networkWith(
		z.object({ id: z.string(), groupIds: z.array(z.string()) }),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		await run(() => need(client, "setDeviceGroups")(input.id, input.groupIds));
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: input.id,
			resourceName: "mesh device groups",
			metadata: { provider: row.name, groupIds: input.groupIds },
		});
		return true;
	}),

	setDeviceTags: networkWith(
		z.object({
			id: z.string(),
			tags: z.array(
				z.string().regex(/^tag:[A-Za-z0-9-]+$/, "Tags look like tag:name"),
			),
		}),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		const owned = `tag:${prefixOf(row)}-`;
		if (input.tags.some((tag) => tag.startsWith(owned))) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: `Tags starting with ${owned} are Dokploy's and set on its own`,
			});
		}
		// Dokploy's server tag carries the rules that let it reach the
		// server; replacing the tag list must not drop it.
		const device = (await run(() => need(client, "listDevices")())).find(
			(item) => item.id === input.id,
		);
		const kept = (device?.tags ?? []).filter((tag) => tag.startsWith(owned));
		const tags = [...kept, ...input.tags];
		await run(() => need(client, "setDeviceTags")(input.id, tags));
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: input.id,
			resourceName: "mesh device tags",
			metadata: { provider: row.name, tags },
		});
		return true;
	}),

	removeDevice: networkWith(
		z.object({ id: z.string(), name: z.string().optional() }),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		if (row.controlPeerId === input.id) {
			throw new TRPCError({
				code: "PRECONDITION_FAILED",
				message:
					"This is the machine Dokploy runs on; removing it cuts Dokploy off from the mesh",
			});
		}
		await run(() => client.removePeer(input.id));
		await audit(ctx, {
			action: "delete",
			resourceType: "security",
			resourceId: input.id,
			resourceName: `mesh device ${input.name ?? input.id}`,
			metadata: { provider: row.name },
		});
		return true;
	}),

	/** Marks the peer Dokploy runs on; it joins the control group or tag. */
	setControlPeer: networkWith(
		z.object({ peerId: z.string().nullable() }),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		await db
			.update(abhashMeshProvider)
			.set({ controlPeerId: input.peerId })
			.where(eq(abhashMeshProvider.id, row.id));
		const added =
			input.peerId && client.ensureControlPeer
				? await run(() =>
						(client.ensureControlPeer as (id: string) => Promise<boolean>)(
							input.peerId as string,
						),
					)
				: false;
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: row.id,
			resourceName: "mesh control peer",
			metadata: { peerId: input.peerId, added },
		});
		return { added };
	}),

	groups: networkProcedure.query(async ({ ctx }) => {
		const { client } = await load(ctx);
		return listOf(client.listGroups?.bind(client));
	}),

	createGroup: networkWith(
		z.object({ name: z.string().trim().min(1).max(60) }),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		if (input.name.startsWith(`${prefixOf(row)}-`)) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: `Names starting with ${prefixOf(row)}- are Dokploy's; pick another`,
			});
		}
		const group = await run(() => need(client, "createGroup")(input.name));
		await audit(ctx, {
			action: "create",
			resourceType: "security",
			resourceId: group.id,
			resourceName: `mesh group ${input.name}`,
		});
		return group;
	}),

	renameGroup: networkWith(
		z.object({
			id: z.string(),
			from: z.string(),
			name: z.string().trim().min(1).max(60),
		}),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		const prefix = `${prefixOf(row)}-`;
		if (input.from.startsWith(prefix) || input.name.startsWith(prefix)) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: `Groups starting with ${prefix} are managed by Dokploy`,
			});
		}
		await run(() => need(client, "renameGroup")(input.id, input.name));
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: input.id,
			resourceName: `mesh group ${input.from} to ${input.name}`,
		});
		return true;
	}),

	setGroupMembers: networkWith(
		z.object({
			id: z.string(),
			name: z.string(),
			peerIds: z.array(z.string()),
		}),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		if (input.name === `${prefixOf(row)}-servers`) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "Servers join this group when they join the mesh from Dokploy",
			});
		}
		await run(() => need(client, "setGroupMembers")(input.id, input.peerIds));
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: input.id,
			resourceName: `mesh group ${input.name} members`,
			metadata: { count: input.peerIds.length },
		});
		return true;
	}),

	deleteGroup: networkWith(
		z.object({ id: z.string(), name: z.string() }),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		if (input.name.startsWith(`${prefixOf(row)}-`)) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "This group is managed by Dokploy",
			});
		}
		const rules = await run(async () => (await client.listRules?.()) ?? []);
		const users = rules.filter(
			(rule) =>
				rule.sources.includes(input.name) ||
				rule.destinations.includes(input.name),
		);
		if (users.length) {
			throw new TRPCError({
				code: "PRECONDITION_FAILED",
				message: `Still used by ${users.map((rule) => rule.name).join(", ")}`,
			});
		}
		await run(() => need(client, "deleteGroup")(input.id));
		await audit(ctx, {
			action: "delete",
			resourceType: "security",
			resourceId: input.id,
			resourceName: `mesh group ${input.name}`,
		});
		return true;
	}),

	rules: networkProcedure.query(async ({ ctx }) => {
		const { row, client } = await load(ctx);
		const result = await listOf(client.listRules?.bind(client));
		const prefix = `${prefixOf(row)}-`;
		return {
			...result,
			items: result.items.map((rule) => ({
				...rule,
				managed:
					rule.name.startsWith(prefix) ||
					(rule.sources.every((entry) => entry.startsWith(`tag:${prefix}`)) &&
						rule.destinations.every((entry) =>
							entry.startsWith(`tag:${prefix}`),
						) &&
						rule.sources.length > 0),
			})),
		};
	}),

	setRuleEnabled: networkWith(
		z.object({ id: z.string(), name: z.string(), enabled: z.boolean() }),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		if (input.name.startsWith(`${prefixOf(row)}-`)) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message:
					"This policy is managed by Dokploy; turning it off would cut Dokploy off from your servers",
			});
		}
		await run(() => need(client, "setRuleEnabled")(input.id, input.enabled));
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: input.id,
			resourceName: `mesh policy ${input.name} ${input.enabled ? "on" : "off"}`,
		});
		return true;
	}),

	routes: networkProcedure.query(async ({ ctx }) => {
		const { client } = await load(ctx);
		return listOf(client.listRoutes?.bind(client));
	}),

	proxies: networkProcedure.query(async ({ ctx }) => {
		const { client } = await load(ctx);
		return listOf(client.listProxies?.bind(client));
	}),

	setRouteEnabled: networkWith(
		z.object({ route: routeInput, enabled: z.boolean() }),
	).mutation(async ({ ctx, input }) => {
		const { client } = await load(ctx);
		await run(() =>
			need(client, "setRouteEnabled")(input.route as MeshRoute, input.enabled),
		);
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: input.route.id,
			resourceName: `mesh route ${input.route.network} ${input.enabled ? "on" : "off"}`,
		});
		return true;
	}),

	dns: networkProcedure.query(async ({ ctx }) => {
		const { client } = await load(ctx);
		if (!client.getDns) return { offered: false, dns: null };
		try {
			return { offered: true, dns: await client.getDns() };
		} catch (error) {
			if (error instanceof MeshNotOffered) return { offered: false, dns: null };
			throw asTrpc(error);
		}
	}),

	keys: networkProcedure.query(async ({ ctx }) => {
		const { client } = await load(ctx);
		return listOf(client.listKeys?.bind(client));
	}),

	/** The key is shown once, in the response, and never stored. */
	createKey: networkWith(
		z.object({
			name: z.string().trim().min(1).max(50),
			reusable: z.boolean(),
			expiresInDays: z.number().int().min(1).max(365),
			assigns: z.array(z.string()).default([]),
		}),
	).mutation(async ({ ctx, input }) => {
		const { row, client } = await load(ctx);
		const created = await run(() =>
			need(
				client,
				"createKey",
			)({
				name: input.name,
				reusable: input.reusable,
				expiresInSeconds: input.expiresInDays * 86_400,
				assigns: input.assigns,
			}),
		);
		await audit(ctx, {
			action: "create",
			resourceType: "security",
			resourceId: created.id,
			resourceName: `mesh join key ${input.name}`,
			metadata: {
				provider: row.name,
				reusable: input.reusable,
				days: input.expiresInDays,
			},
		});
		return created;
	}),

	revokeKey: networkWith(
		z.object({ id: z.string(), name: z.string().optional() }),
	).mutation(async ({ ctx, input }) => {
		const { client } = await load(ctx);
		await run(() => need(client, "revokeKey")(input.id));
		await audit(ctx, {
			action: "delete",
			resourceType: "security",
			resourceId: input.id,
			resourceName: `mesh join key ${input.name ?? input.id}`,
		});
		return true;
	}),

	postures: networkProcedure.query(async ({ ctx }) => {
		const { client } = await load(ctx);
		return listOf(client.listPostures?.bind(client));
	}),

	createPosture: networkWith(
		z.object({
			name: z.string().trim().min(1).max(60),
			description: z.string().max(200).optional(),
			checks: z.record(z.string(), z.unknown()),
			attachTo: z.string().optional(),
		}),
	).mutation(async ({ ctx, input }) => {
		const { client } = await load(ctx);
		const created = await run(() =>
			need(
				client,
				"createPosture",
			)({
				name: input.name,
				description: input.description,
				checks: input.checks,
			}),
		);
		if (input.attachTo) {
			await run(() =>
				need(client, "attachPosture")(created.id, input.attachTo as string),
			);
		}
		await audit(ctx, {
			action: "create",
			resourceType: "security",
			resourceId: created.id,
			resourceName: `mesh device check ${input.name}`,
			metadata: { attachTo: input.attachTo ?? null },
		});
		return created;
	}),

	attachPosture: networkWith(
		z.object({ postureId: z.string(), ruleId: z.string() }),
	).mutation(async ({ ctx, input }) => {
		const { client } = await load(ctx);
		await run(() =>
			need(client, "attachPosture")(input.postureId, input.ruleId),
		);
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: input.ruleId,
			resourceName: "mesh device check attached",
			metadata: { postureId: input.postureId },
		});
		return true;
	}),

	policy: networkProcedure.query(async ({ ctx }) => {
		const { row } = await load(ctx);
		const document = await run(() => readPolicyDocument(row));
		return {
			...document,
			owned: ownedLines(row, document.format, document.content),
			prefix: prefixOf(row),
		};
	}),

	previewPolicy: networkWith(
		z.object({ content: z.string().max(1_000_000), version: z.string() }),
	).mutation(async ({ ctx, input }) => {
		const { row } = await load(ctx);
		const preview = await run(() =>
			runPreview(row, input.content, input.version),
		);
		return {
			problems: preview.problems,
			changes: preview.changes,
			diff: preview.diff,
			stale: preview.stale,
			currentVersion: preview.current.version,
		};
	}),

	applyPolicy: networkWith(
		z.object({
			content: z.string().max(1_000_000),
			version: z.string(),
			note: z.string().max(300).optional(),
		}),
	).mutation(async ({ ctx, input }) => {
		const { row } = await load(ctx);
		const result = await run(() =>
			runApply(row, {
				content: input.content,
				version: input.version,
				source: "dokploy",
				actor: actorName(ctx),
				note: input.note ?? null,
			}),
		);
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: row.id,
			resourceName: `mesh policy ${row.name}`,
			metadata: { changes: result.changes, note: input.note ?? null },
		});
		if (result.recorded) {
			void openPolicyPullRequest(
				row,
				result.recorded.content,
				`${actorName(ctx)} changed the policy of ${row.name} in Dokploy${input.note ? `: ${input.note}` : "."}`,
			).catch((error) => console.error("[mesh] pull request:", error));
		}
		return { version: result.version, changes: result.changes };
	}),

	history: networkProcedure.query(async ({ ctx }) => {
		const { row } = await load(ctx);
		return listPolicyVersions(row.id);
	}),

	version: networkWith(z.object({ id: z.string() })).query(
		async ({ ctx, input }) => {
			const { row } = await load(ctx);
			return run(() => findPolicyVersion(row.id, input.id));
		},
	),

	compareVersions: networkWith(
		z.object({ from: z.string(), to: z.string() }),
	).query(async ({ ctx, input }) => {
		const { row } = await load(ctx);
		const [from, to] = await run(() =>
			Promise.all([
				findPolicyVersion(row.id, input.from),
				findPolicyVersion(row.id, input.to),
			]),
		);
		return diffLines(from.content, to.content);
	}),

	githubAccounts: adminProcedure.query(async ({ ctx }) => {
		const rows = await db.query.github.findMany({
			with: { gitProvider: true },
		});
		return rows
			.filter(
				(row) =>
					row.gitProvider.organizationId === ctx.session.activeOrganizationId &&
					row.githubAppId,
			)
			.map((row) => ({ githubId: row.githubId, name: row.gitProvider.name }));
	}),

	setRepoLink: adminProcedure
		// The v0.53.0 input plus an optional providerId; null unlinks the
		// preferred network's file.
		.input(repoLinkInput.extend(networkField).nullable())
		.mutation(async ({ ctx, input }) => {
			const { row } = await load({ ...ctx, networkId: input?.providerId });
			const link = input
				? (({ providerId: _network, ...rest }) => rest)(input)
				: null;
			if (link) await githubOf(ctx.session.activeOrganizationId, link.githubId);
			await setPolicyRepo(row.id, link);
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceId: row.id,
				resourceName: `mesh policy repository ${link ? `${link.owner}/${link.repo}:${link.path}` : "unlinked"}`,
			});
			return true;
		}),

	/** Unlinks the policy file of one network, or of the preferred one. */
	unlinkRepo: networkProcedure.mutation(async ({ ctx }) => {
		const { row } = await load(ctx);
		await setPolicyRepo(row.id, null);
		await audit(ctx, {
			action: "update",
			resourceType: "security",
			resourceId: row.id,
			resourceName: "mesh policy repository unlinked",
		});
		return true;
	}),

	servers: adminProcedure.query(async ({ ctx }) =>
		db.query.server.findMany({
			where: eq(server.organizationId, ctx.session.activeOrganizationId),
			columns: { serverId: true, name: true },
		}),
	),
});
