import { db } from "@dokploy/server/db";
import {
	abhashServerBaseline,
	type BaselinePiece,
	server,
} from "@dokploy/server/db/schema";
import { enqueueJobForActor } from "@dokploy/server/services/abhash/agents";
import "@dokploy/server/services/abhash/baseline/jobs";
import {
	activePieces,
	applyBaseline,
	BASELINE_VERSION,
	ensureBaselineRow,
	getBaselineReport,
	getBaselineSettings,
	HOST,
	hostOrganizationId,
	hostRules,
	PIECES,
	publishedDatabases,
	REBOOT_WINDOW,
	setBaselineSettings,
	setKeptScope,
} from "@dokploy/server/services/abhash/baseline";
import {
	compileRules,
	contextFor,
	keptRules,
	wouldLockOut,
} from "@dokploy/server/services/abhash/firewall";
import { isFlagEnabled } from "@dokploy/server/services/abhash/flags";
import { TRPCError } from "@trpc/server";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import { adminProcedure, createTRPCRouter } from "../../trpc";

const piece = z.enum(["firewall", "ssh", "fail2ban", "updates", "sysctl"]);

const asTrpc = (error: unknown) =>
	new TRPCError({
		code: "BAD_REQUEST",
		message: error instanceof Error ? error.message : String(error),
	});

/** A server of this organization, or the host for the organization that owns it. */
const ownTarget = async (organizationId: string, target: string) => {
	if (target === HOST) {
		if ((await hostOrganizationId()) !== organizationId) {
			throw new TRPCError({ code: "NOT_FOUND", message: "Server not found" });
		}
		return { target, name: "Dokploy host" };
	}
	const row = await db.query.server.findFirst({
		where: and(
			eq(server.serverId, target),
			eq(server.organizationId, organizationId),
		),
		columns: { serverId: true, name: true },
	});
	if (!row)
		throw new TRPCError({ code: "NOT_FOUND", message: "Server not found" });
	return { target, name: row.name };
};

type Ctx = {
	session: { activeOrganizationId: string };
	user: { id: string; email: string };
	actor?: Parameters<typeof enqueueJobForActor>[2]["actor"];
};

/**
 * Through the job engine when it is on, so an agent's apply needs the same
 * approval as any other destructive job. Without it, a person's apply runs
 * here in the background; an agent's can't, since there is nothing to hold
 * the approval.
 */
const dispatch = async (
	ctx: Ctx,
	targets: string[],
	pieces?: BaselinePiece[],
) => {
	const organizationId = ctx.session.activeOrganizationId;
	const actor = ctx.actor ?? {
		type: "user" as const,
		id: ctx.user.id,
		name: ctx.user.email,
	};
	if (await isFlagEnabled("jobs.enabled")) {
		const queued = await enqueueJobForActor(
			"baseline.apply",
			{ organizationId, targets, pieces },
			{ actor, organizationId },
		);
		return {
			jobId: queued.job?.id ?? null,
			approvalId: queued.approval?.id ?? null,
		};
	}
	if (actor.type !== "user") {
		throw new Error(
			"Background jobs are off, so the baseline can only be applied from the Security page",
		);
	}
	void (async () => {
		for (const target of targets) {
			await applyBaseline(target, organizationId, { pieces }).catch((error) =>
				console.error(`[baseline] ${target}:`, error),
			);
		}
	})();
	return { jobId: null, approvalId: null };
};

const portInput = z.object({
	target: z.string(),
	protocol: z.enum(["tcp", "udp"]),
	port: z.number().int().min(1).max(65535),
});

export const abhashBaselineRouter = createTRPCRouter({
	overview: adminProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const [settings, report, servers, rows, hostOrg, databases] =
			await Promise.all([
				getBaselineSettings(organizationId),
				getBaselineReport(organizationId),
				db.query.server.findMany({
					where: eq(server.organizationId, organizationId),
					orderBy: [asc(server.name)],
					columns: { serverId: true, name: true, ipAddress: true },
				}),
				db.query.abhashServerBaseline.findMany({
					where: eq(abhashServerBaseline.organizationId, organizationId),
				}),
				hostOrganizationId(),
				publishedDatabases(organizationId),
			]);
		const byTarget = new Map(rows.map((row) => [row.target, row]));
		const targets = [
			...servers.map((row) => ({
				target: row.serverId,
				name: row.name,
				address: row.ipAddress,
			})),
			...(hostOrg === organizationId
				? [{ target: HOST, name: "Dokploy host", address: "" }]
				: []),
		].map((entry) => {
			const row = byTarget.get(entry.target);
			return {
				...entry,
				status: row?.status ?? ("pending" as const),
				version: row?.version ?? 0,
				upToDate: (row?.version ?? 0) >= BASELINE_VERSION,
				optedOut: row?.optedOut ?? false,
				disabledPieces: row?.disabledPieces ?? [],
				driftAction: row?.driftAction ?? ("notify" as const),
				passwordOff: row?.passwordOff ?? false,
				openDatabases: row?.openDatabases ?? [],
				keptPorts: row?.keptPorts ?? [],
				lastResult: row?.lastResult ?? null,
				lastDrift: row?.lastDrift ?? null,
				appliedAt: row?.appliedAt ?? null,
			};
		});
		return {
			settings,
			report,
			targets,
			databases,
			pieces: PIECES,
			version: BASELINE_VERSION,
		};
	}),

	saveSettings: adminProcedure
		.input(
			z.object({
				auto: z.boolean(),
				rebootWindow: z
					.string()
					.regex(REBOOT_WINDOW, "A time like 04:00")
					.nullable(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const saved = await setBaselineSettings(
				ctx.session.activeOrganizationId,
				input,
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceName: "security baseline settings",
				metadata: input,
			});
			return saved;
		}),

	setServer: adminProcedure
		.input(
			z.object({
				target: z.string(),
				optedOut: z.boolean().optional(),
				disabledPieces: z.array(piece).optional(),
				driftAction: z.enum(["notify", "restore"]).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const owned = await ownTarget(organizationId, input.target);
			await ensureBaselineRow(input.target, organizationId);
			const { target, ...values } = input;
			await db
				.update(abhashServerBaseline)
				.set({ ...values, updatedAt: new Date() })
				.where(eq(abhashServerBaseline.target, target));
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceId: target,
				resourceName: `security baseline ${owned.name}`,
				metadata: values,
			});
			return true;
		}),

	/** What applying would do on a server, without touching it. */
	plan: adminProcedure
		.input(z.object({ target: z.string() }))
		.query(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			await ownTarget(organizationId, input.target);
			const row = await db.query.abhashServerBaseline.findFirst({
				where: eq(abhashServerBaseline.target, input.target),
			});
			const kept = row?.keptPorts ?? [];
			try {
				if (input.target === HOST) {
					const rules = [
						...keptRules(kept, { meshSubnet: null, sshPort: 22 }),
						...hostRules({ sshPort: 22, meshSubnet: null, swarmPeers: [] }),
					];
					return {
						pieces: activePieces(row?.disabledPieces ?? []),
						rules,
						lockout: null,
						kept,
						firstPass: !row?.appliedAt,
						optedOut: row?.optedOut ?? false,
					};
				}
				const context = await contextFor(input.target, organizationId);
				const rules = await compileRules(context);
				return {
					pieces: activePieces(row?.disabledPieces ?? []),
					rules,
					lockout: wouldLockOut(rules, context),
					kept,
					firstPass: !row?.appliedAt,
					optedOut: row?.optedOut ?? false,
				};
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	applyNow: adminProcedure
		.input(
			z.object({
				targets: z.array(z.string()).min(1).max(100),
				pieces: z.array(piece).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			for (const target of input.targets) {
				await ownTarget(organizationId, target);
			}
			try {
				const result = await dispatch(ctx, input.targets, input.pieces);
				await audit(ctx, {
					action: "run",
					resourceType: "security",
					resourceName: "security baseline apply",
					metadata: {
						targets: input.targets.length,
						pieces: input.pieces ?? "all",
						approval: !!result.approvalId,
					},
				});
				return result;
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	/** Every port that is open to the internet because the baseline kept it, plus databases opened on purpose. */
	openPorts: adminProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const [rows, servers, databases] = await Promise.all([
			db.query.abhashServerBaseline.findMany({
				where: eq(abhashServerBaseline.organizationId, organizationId),
			}),
			db.query.server.findMany({
				where: eq(server.organizationId, organizationId),
				columns: { serverId: true, name: true },
			}),
			publishedDatabases(organizationId),
		]);
		const names = new Map(servers.map((row) => [row.serverId, row.name]));
		const name = (target: string) =>
			target === HOST ? "Dokploy host" : (names.get(target) ?? target);
		return [
			...rows.flatMap((row) =>
				row.keptPorts
					.filter((port) => port.scope !== "closed")
					.map((port) => ({
						kind: "kept" as const,
						target: row.target,
						name: name(row.target),
						...port,
						database: null as string | null,
					})),
			),
			...databases
				.filter((database) =>
					rows
						.find((row) => row.target === database.serverId)
						?.openDatabases.includes(database.appName),
				)
				.map((database) => ({
					kind: "database" as const,
					target: database.serverId,
					name: database.serverName,
					protocol: "tcp" as const,
					port: database.port,
					chain: "docker" as const,
					scope: "any" as const,
					process: database.name,
					keptAt: "",
					database: database.appName,
				})),
		];
	}),

	setPort: adminProcedure
		.input(portInput.extend({ scope: z.enum(["any", "mesh", "closed"]) }))
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const owned = await ownTarget(organizationId, input.target);
			const row = await ensureBaselineRow(input.target, organizationId);
			if (
				!row.keptPorts.some(
					(port) =>
						port.protocol === input.protocol && port.port === input.port,
				)
			) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "That port isn't on the kept list",
				});
			}
			await setKeptScope(input.target, organizationId, input, input.scope);
			try {
				const result = await dispatch(ctx, [input.target], ["firewall"]);
				await audit(ctx, {
					action: "update",
					resourceType: "security",
					resourceId: input.target,
					resourceName: `kept port ${input.port}/${input.protocol} on ${owned.name}`,
					metadata: { scope: input.scope, approval: !!result.approvalId },
				});
				return result;
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	setDatabaseOpen: adminProcedure
		.input(
			z.object({
				serverId: z.string(),
				appName: z.string().min(1),
				open: z.boolean(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const owned = await ownTarget(organizationId, input.serverId);
			const row = await ensureBaselineRow(input.serverId, organizationId);
			const next = input.open
				? [...new Set([...row.openDatabases, input.appName])]
				: row.openDatabases.filter((name) => name !== input.appName);
			await db
				.update(abhashServerBaseline)
				.set({ openDatabases: next, updatedAt: new Date() })
				.where(eq(abhashServerBaseline.target, input.serverId));
			try {
				const result = await dispatch(ctx, [input.serverId], ["firewall"]);
				await audit(ctx, {
					action: "update",
					resourceType: "security",
					resourceId: input.serverId,
					resourceName: `database ${input.appName} on ${owned.name}`,
					metadata: { openToInternet: input.open },
				});
				return result;
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	turnOffPasswordLogin: adminProcedure
		.input(z.object({ target: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const organizationId = ctx.session.activeOrganizationId;
			const owned = await ownTarget(organizationId, input.target);
			await ensureBaselineRow(input.target, organizationId);
			await db
				.update(abhashServerBaseline)
				.set({ passwordOff: true, updatedAt: new Date() })
				.where(eq(abhashServerBaseline.target, input.target));
			try {
				const result = await dispatch(ctx, [input.target], ["ssh"]);
				await audit(ctx, {
					action: "update",
					resourceType: "security",
					resourceId: input.target,
					resourceName: `password login on ${owned.name}`,
					metadata: { off: true },
				});
				return result;
			} catch (error) {
				throw asTrpc(error);
			}
		}),
});
