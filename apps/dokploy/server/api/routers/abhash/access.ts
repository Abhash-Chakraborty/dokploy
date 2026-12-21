import { db } from "@dokploy/server/db";
import {
	abhashMemberMeta,
	abhashRoleBinding,
	abhashTeam,
	abhashTeamMember,
	gitProvider,
	member,
	organization,
	organizationRole,
	passkey,
	projects,
	server,
	session,
} from "@dokploy/server/db/schema";
import {
	checkEmailAllowed,
	domainOf,
	type EmailDomainPolicy,
	getEmailPolicy,
	membersOutsidePolicy,
	normalizePolicy,
	saveEmailPolicy,
} from "@dokploy/server/services/abhash/access-rules/email-policy";
import {
	extendExternal,
	externalForMember,
	externalsIn,
	makeInternal,
	setExternal,
} from "@dokploy/server/services/abhash/access-rules/externals";
import {
	assertAccountOnlyHere,
	createPasswordResetToken,
	deleteAccountWithoutOrganization,
	findLeftoverAccount,
	otherMemberships,
	resetSecondFactors,
	signOutEverywhere,
} from "@dokploy/server/services/abhash/account-recovery";
import {
	isFlagEnabled,
	setSetting,
} from "@dokploy/server/services/abhash/flags";
import { notifyRoleChanged } from "@dokploy/server/services/abhash/notifications/security-events";
import {
	assertGrantChangeAllowed,
	assertTeamChangeAllowed,
	orgOwnerIds,
} from "@dokploy/server/services/abhash/owner-guard";
import {
	BINDING_ROLES,
	explainAccess,
	previewAccessChange,
	rbacV2Enabled,
	switchRbacV2,
} from "@dokploy/server/services/abhash/rbac";
import {
	assertBindingRole,
	assertScopeInOrg,
} from "@dokploy/server/services/abhash/rbac/validate";
import {
	reactivateUser,
	suspendUser,
} from "@dokploy/server/services/abhash/suspension";
import {
	hasSecondFactor,
	isTwoFactorRequired,
	needsTwoFactorSetup,
	secondFactorsOf,
	setTwoFactorRequired,
} from "@dokploy/server/services/abhash/two-factor-gate";
import { transferGitProvidersToOrganizationOwner } from "@dokploy/server/services/git-provider";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
	requireSensitiveVerification,
	withPermission,
} from "../../trpc";

const scopeType = z.enum([
	"organization",
	"project",
	"environment",
	"service",
	"server",
	"gitProvider",
]);

const slugify = (name: string) =>
	name
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 60) || "team";

const notFound = (what: string) =>
	new TRPCError({ code: "NOT_FOUND", message: `${what} not found` });

const ownerOnly = (role: string) => {
	if (role !== "owner") {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: "Only the organization owner can change this",
		});
	}
};

const assertSubjectInOrg = async (
	organizationId: string,
	subjectType: "user" | "team",
	subjectId: string,
) => {
	const found =
		subjectType === "user"
			? await db.query.member.findFirst({
					where: and(
						eq(member.organizationId, organizationId),
						eq(member.userId, subjectId),
					),
					columns: { id: true },
				})
			: await db.query.abhashTeam.findFirst({
					where: and(
						eq(abhashTeam.organizationId, organizationId),
						eq(abhashTeam.id, subjectId),
					),
					columns: { id: true },
				});
	if (!found) throw notFound(subjectType === "user" ? "Member" : "Team");
};

const displayName = (u: { firstName: string; lastName: string }) =>
	`${u.firstName} ${u.lastName}`.trim();

const teamsRouter = createTRPCRouter({
	list: withPermission("member", "read").query(async ({ ctx }) => {
		const teams = await db.query.abhashTeam.findMany({
			where: eq(abhashTeam.organizationId, ctx.session.activeOrganizationId),
			with: {
				members: {
					with: {
						user: {
							columns: {
								id: true,
								firstName: true,
								lastName: true,
								email: true,
								image: true,
							},
						},
					},
				},
			},
			orderBy: (t, { asc }) => [asc(t.name)],
		});
		return teams.map((team) => ({
			...team,
			members: team.members.map((m) => ({
				...m,
				user: { ...m.user, name: displayName(m.user) },
			})),
		}));
	}),

	create: adminProcedure
		.input(
			z.object({
				name: z.string().trim().min(1).max(80),
				description: z.string().trim().max(300).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const [team] = await db
				.insert(abhashTeam)
				.values({
					organizationId: orgId,
					name: input.name,
					slug: slugify(input.name),
					description: input.description,
				})
				.onConflictDoNothing()
				.returning();
			if (!team) {
				throw new TRPCError({
					code: "CONFLICT",
					message: "A team with this name already exists",
				});
			}
			await audit(ctx, {
				action: "create",
				resourceType: "team",
				resourceId: team.id,
				resourceName: team.name,
			});
			return team;
		}),

	update: adminProcedure
		.input(
			z.object({
				teamId: z.string(),
				name: z.string().trim().min(1).max(80),
				description: z.string().trim().max(300).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const [team] = await db
				.update(abhashTeam)
				.set({
					name: input.name,
					slug: slugify(input.name),
					description: input.description,
				})
				.where(
					and(
						eq(abhashTeam.id, input.teamId),
						eq(abhashTeam.organizationId, ctx.session.activeOrganizationId),
					),
				)
				.returning();
			if (!team) throw notFound("Team");
			await audit(ctx, {
				action: "update",
				resourceType: "team",
				resourceId: team.id,
				resourceName: team.name,
			});
			return team;
		}),

	remove: adminProcedure
		.input(z.object({ teamId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const [team] = await db
				.delete(abhashTeam)
				.where(
					and(
						eq(abhashTeam.id, input.teamId),
						eq(abhashTeam.organizationId, ctx.session.activeOrganizationId),
					),
				)
				.returning();
			if (!team) throw notFound("Team");
			await audit(ctx, {
				action: "delete",
				resourceType: "team",
				resourceId: team.id,
				resourceName: team.name,
			});
			return true;
		}),

	setMembers: adminProcedure
		.input(z.object({ teamId: z.string(), userIds: z.array(z.string()) }))
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const team = await db.query.abhashTeam.findFirst({
				where: and(
					eq(abhashTeam.id, input.teamId),
					eq(abhashTeam.organizationId, orgId),
				),
			});
			if (!team) throw notFound("Team");
			const current = await db.query.abhashTeamMember.findMany({
				where: and(
					eq(abhashTeamMember.teamId, team.id),
					eq(abhashTeamMember.source, "manual"),
				),
				columns: { userId: true },
			});
			assertTeamChangeAllowed(
				current.map((m) => m.userId),
				input.userIds,
				ctx.user.id,
				await orgOwnerIds(orgId),
			);
			const members = input.userIds.length
				? await db.query.member.findMany({
						where: and(
							eq(member.organizationId, orgId),
							inArray(member.userId, input.userIds),
						),
						columns: { userId: true },
					})
				: [];
			if (members.length !== new Set(input.userIds).size) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Every team member must belong to this organization",
				});
			}
			// Only manual memberships are edited here; SSO/SCIM rows stay as synced.
			await db.transaction(async (tx) => {
				await tx
					.delete(abhashTeamMember)
					.where(
						and(
							eq(abhashTeamMember.teamId, team.id),
							eq(abhashTeamMember.source, "manual"),
						),
					);
				if (input.userIds.length) {
					await tx
						.insert(abhashTeamMember)
						.values(
							[...new Set(input.userIds)].map((userId) => ({
								teamId: team.id,
								userId,
								source: "manual" as const,
							})),
						)
						.onConflictDoNothing();
				}
			});
			await audit(ctx, {
				action: "update",
				resourceType: "team",
				resourceId: team.id,
				resourceName: team.name,
				metadata: { members: input.userIds },
			});
			return true;
		}),
});

const LEGACY_COLUMNS = {
	project: "accessedProjects",
	environment: "accessedEnvironments",
	service: "accessedServices",
	server: "accessedServers",
	gitProvider: "accessedGitProviders",
} as const;

/**
 * Carried-over access is mirrored from the member's legacy lists, and the
 * mirror is rebuilt whenever they change. Revoking it must edit the list too,
 * or the next sync would bring it back.
 */
const dropFromLegacyList = async (
	organizationId: string,
	userId: string,
	type: z.infer<typeof scopeType>,
	scopeId: string,
) => {
	if (type === "organization") return;
	const column = LEGACY_COLUMNS[type];
	const row = await db.query.member.findFirst({
		where: and(
			eq(member.organizationId, organizationId),
			eq(member.userId, userId),
		),
	});
	if (!row) return;
	await db
		.update(member)
		.set({ [column]: row[column].filter((id) => id !== scopeId) })
		.where(eq(member.id, row.id));
};

const bindingsRouter = createTRPCRouter({
	list: withPermission("member", "read")
		.input(
			z
				.object({
					subjectType: z.enum(["user", "team"]).optional(),
					subjectId: z.string().optional(),
				})
				.optional(),
		)
		.query(async ({ ctx, input }) =>
			db.query.abhashRoleBinding.findMany({
				where: and(
					eq(
						abhashRoleBinding.organizationId,
						ctx.session.activeOrganizationId,
					),
					...(input?.subjectType
						? [eq(abhashRoleBinding.subjectType, input.subjectType)]
						: []),
					...(input?.subjectId
						? [eq(abhashRoleBinding.subjectId, input.subjectId)]
						: []),
				),
				orderBy: (b, { asc }) => [asc(b.createdAt)],
			}),
		),

	create: adminProcedure
		.input(
			z.object({
				subjectType: z.enum(["user", "team"]),
				subjectId: z.string(),
				role: z.string().min(1),
				scopeType,
				scopeId: z.string().default(""),
				inherit: z.boolean().default(true),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const scopeId = input.scopeType === "organization" ? "" : input.scopeId;
			if (input.scopeType !== "organization" && !scopeId) {
				throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a scope" });
			}
			await assertSubjectInOrg(orgId, input.subjectType, input.subjectId);
			assertGrantChangeAllowed(input, ctx.user.id, await orgOwnerIds(orgId));
			await assertBindingRole(orgId, input.role);
			await assertScopeInOrg(orgId, input.scopeType, scopeId);
			const [binding] = await db
				.insert(abhashRoleBinding)
				.values({
					organizationId: orgId,
					subjectType: input.subjectType,
					subjectId: input.subjectId,
					role: input.role,
					scopeType: input.scopeType,
					scopeId,
					inherit: input.inherit,
					source: "manual",
					createdBy: ctx.user.id,
				})
				.onConflictDoNothing()
				.returning();
			await audit(ctx, {
				action: "create",
				resourceType: "roleBinding",
				resourceId: binding?.id,
				metadata: { ...input, scopeId },
			});
			return binding ?? null;
		}),

	remove: adminProcedure
		.input(z.object({ bindingId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const where = and(
				eq(abhashRoleBinding.id, input.bindingId),
				eq(abhashRoleBinding.organizationId, orgId),
			);
			const existing = await db.query.abhashRoleBinding.findFirst({ where });
			if (!existing) throw notFound("Grant");
			assertGrantChangeAllowed(existing, ctx.user.id, await orgOwnerIds(orgId));
			const [binding] = await db
				.delete(abhashRoleBinding)
				.where(where)
				.returning();
			if (!binding) throw notFound("Grant");
			if (binding.source === "legacy" && binding.subjectType === "user") {
				await dropFromLegacyList(
					ctx.session.activeOrganizationId,
					binding.subjectId,
					binding.scopeType,
					binding.scopeId,
				);
			}
			await audit(ctx, {
				action: "delete",
				resourceType: "roleBinding",
				resourceId: binding.id,
				metadata: binding,
			});
			return true;
		}),
});

/**
 * The member being acted on, checked against the caller: never the owner,
 * never yourself, and only the owner may act on another admin.
 */
/** Agents are managed on the Agents page; people-only actions refuse them. */
const refuseAgent = async (userId: string, action: string) => {
	const agent = await db.query.abhashAgent.findFirst({
		where: (row, { eq: equals }) => equals(row.userId, userId),
		columns: { id: true },
	});
	if (agent) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `An agent cannot be ${action}. Manage it on the Agents page.`,
		});
	}
};

const targetMember = async (
	ctx: {
		session: { activeOrganizationId: string };
		user: { id: string; role: string };
	},
	where: { memberId: string } | { userId: string },
) => {
	const row = await db.query.member.findFirst({
		where: and(
			"memberId" in where
				? eq(member.id, where.memberId)
				: eq(member.userId, where.userId),
			eq(member.organizationId, ctx.session.activeOrganizationId),
		),
	});
	if (!row) throw notFound("Member");
	if (row.role === "owner") {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: "The owner cannot be changed this way; transfer ownership first",
		});
	}
	if (row.userId === ctx.user.id) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: "You cannot do this to yourself",
		});
	}
	if (row.role === "admin" && ctx.user.role !== "owner") {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: "Only the owner can act on another admin",
		});
	}
	return row;
};

type ExternalRow = Awaited<ReturnType<typeof externalsIn>>[number];

const externalView = (row: ExternalRow | undefined) =>
	row
		? {
				expiresAt: row.expiresAt,
				sponsorUserId: row.sponsorUserId,
				note: row.note,
				endedAt: row.endedAt,
			}
		: null;

const policyInput = z.object({
	allowed: z.array(z.string().max(253)).max(200),
	blocked: z.array(z.string().max(253)).max(200),
	exceptions: z.array(z.string().max(320)).max(500),
	externalsAnyDomain: z.boolean(),
});

const emailPolicyRouter = createTRPCRouter({
	get: adminProcedure.query(async ({ ctx }) => {
		const orgId = ctx.session.activeOrganizationId;
		const policy = await getEmailPolicy(orgId);
		return { policy, outside: await membersOutsidePolicy(orgId, policy) };
	}),

	/**
	 * Only governs who may join; nobody already in is removed. Saving a policy
	 * that would turn away the caller's own address needs `allowSelf`, so the
	 * page can ask first.
	 */
	save: adminProcedure
		.input(policyInput.extend({ allowSelf: z.boolean().default(false) }))
		.mutation(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const { allowSelf, ...raw } = input;
			let policy: EmailDomainPolicy;
			try {
				policy = normalizePolicy(raw);
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: error instanceof Error ? error.message : "Invalid policy",
				});
			}
			const self = checkEmailAllowed(policy, ctx.user.email);
			if (!self.ok && !allowSelf) {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: `${domainOf(ctx.user.email)} is your own domain. With these rules, new people from it couldn't join.`,
				});
			}
			await saveEmailPolicy(orgId, policy, ctx.user.id);
			await audit(ctx, {
				action: "update",
				resourceType: "organization",
				resourceId: orgId,
				metadata: { emailPolicy: policy },
			});
			return { policy, outside: await membersOutsidePolicy(orgId, policy) };
		}),
});

const membersRouter = createTRPCRouter({
	list: withPermission("member", "read").query(async ({ ctx }) => {
		const orgId = ctx.session.activeOrganizationId;
		const [rows, teams, suspensions, metas, passkeys] = await Promise.all([
			db.query.member.findMany({
				where: eq(member.organizationId, orgId),
				with: {
					user: {
						columns: {
							id: true,
							firstName: true,
							lastName: true,
							email: true,
							image: true,
							banned: true,
							twoFactorEnabled: true,
						},
					},
				},
				orderBy: (m, { asc }) => [asc(m.createdAt)],
			}),
			db
				.select({
					userId: abhashTeamMember.userId,
					teamId: abhashTeam.id,
					name: abhashTeam.name,
				})
				.from(abhashTeamMember)
				.innerJoin(abhashTeam, eq(abhashTeam.id, abhashTeamMember.teamId))
				.where(eq(abhashTeam.organizationId, orgId)),
			db.query.abhashUserSuspension.findMany(),
			db.query.abhashMemberMeta.findMany(),
			db
				.selectDistinct({ userId: passkey.userId })
				.from(passkey)
				.innerJoin(member, eq(member.userId, passkey.userId))
				.where(eq(member.organizationId, orgId)),
		]);
		const externals = new Map(
			(await externalsIn(orgId)).map((e) => [e.memberId, e]),
		);
		const withPasskey = new Set(passkeys.map((p) => p.userId));
		const suspended = new Map(suspensions.map((s) => [s.userId, s]));
		const meta = new Map(metas.map((m) => [m.memberId, m]));
		return rows.map((row) => ({
			memberId: row.id,
			userId: row.userId,
			role: row.role,
			createdAt: row.createdAt,
			user: { ...row.user, name: displayName(row.user) },
			hasPasskey: withPasskey.has(row.userId),
			teams: [
				...new Map(
					teams
						.filter((t) => t.userId === row.userId)
						.map((t) => [t.teamId, { id: t.teamId, name: t.name }]),
				).values(),
			],
			suspension: suspended.get(row.userId) ?? null,
			roleSource: meta.get(row.id)?.roleSource ?? "manual",
			rolePinned: meta.get(row.id)?.rolePinned ?? false,
			apiKeysOff: meta.get(row.id)?.apiKeysOff ?? false,
			external: externalView(externals.get(row.id)),
		}));
	}),

	setExternal: adminProcedure
		.input(
			z.object({
				memberId: z.string(),
				expiresAt: z.coerce.date().nullable(),
				sponsorUserId: z.string().min(1).nullable(),
				note: z.string().trim().max(300).nullable(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const target = await targetMember(ctx, { memberId: input.memberId });
			await refuseAgent(target.userId, "marked external");
			if (input.expiresAt && input.expiresAt <= new Date()) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Pick an end date in the future",
				});
			}
			const { memberId, ...terms } = input;
			await setExternal({
				memberId,
				organizationId: ctx.session.activeOrganizationId,
				terms,
				by: ctx.user.id,
			});
			await audit(ctx, {
				action: "update",
				resourceType: "user",
				resourceId: target.userId,
				metadata: { external: terms },
			});
			return true;
		}),

	extendExternal: adminProcedure
		.input(z.object({ memberId: z.string(), reactivate: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			const target = await targetMember(ctx, { memberId: input.memberId });
			const result = await extendExternal({
				memberId: input.memberId,
				organizationId: ctx.session.activeOrganizationId,
			});
			const suspension = await db.query.abhashUserSuspension.findFirst({
				where: (s, { eq }) => eq(s.userId, target.userId),
			});
			const reactivated = input.reactivate && !!suspension;
			if (reactivated) {
				await reactivateUser({ userId: target.userId, actorId: ctx.user.id });
			}
			await audit(ctx, {
				action: "update",
				resourceType: "user",
				resourceId: target.userId,
				metadata: { externalUntil: result.expiresAt, reactivated },
			});
			return {
				expiresAt: result.expiresAt,
				reactivated,
				stillSuspended: !!suspension && !reactivated,
			};
		}),

	makeInternal: adminProcedure
		.input(z.object({ memberId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const target = await targetMember(ctx, { memberId: input.memberId });
			await makeInternal(input.memberId, ctx.session.activeOrganizationId);
			await audit(ctx, {
				action: "update",
				resourceType: "user",
				resourceId: target.userId,
				metadata: { external: null },
			});
			return true;
		}),

	suspend: adminProcedure
		.input(
			z.object({ userId: z.string(), reason: z.string().max(300).optional() }),
		)
		.mutation(async ({ ctx, input }) => {
			await targetMember(ctx, { userId: input.userId });
			await refuseAgent(input.userId, "suspended (pause it instead)");
			await suspendUser({
				userId: input.userId,
				actorId: ctx.user.id,
				source: "manual",
				reason: input.reason,
			});
			await audit(ctx, {
				action: "suspend",
				resourceType: "user",
				resourceId: input.userId,
				metadata: { reason: input.reason },
			});
			return true;
		}),

	reactivate: adminProcedure
		.input(z.object({ userId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			await targetMember(ctx, { userId: input.userId });
			await reactivateUser({ userId: input.userId, actorId: ctx.user.id });
			await audit(ctx, {
				action: "reactivate",
				resourceType: "user",
				resourceId: input.userId,
			});
			return true;
		}),

	setRolePinned: adminProcedure
		.input(z.object({ memberId: z.string(), pinned: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			const row = await db.query.member.findFirst({
				where: and(
					eq(member.id, input.memberId),
					eq(member.organizationId, ctx.session.activeOrganizationId),
				),
			});
			if (!row) throw notFound("Member");
			await refuseAgent(
				row.userId,
				"pinned to an SSO role (SSO never manages it)",
			);
			await db
				.insert(abhashMemberMeta)
				.values({ memberId: row.id, rolePinned: input.pinned })
				.onConflictDoUpdate({
					target: abhashMemberMeta.memberId,
					set: { rolePinned: input.pinned },
				});
			await audit(ctx, {
				action: "update",
				resourceType: "user",
				resourceId: row.userId,
				metadata: { rolePinned: input.pinned },
			});
			return true;
		}),

	setApiKeys: adminProcedure
		.input(z.object({ memberId: z.string(), enabled: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			const row = await targetMember(ctx, { memberId: input.memberId });
			if (row.role === "admin") {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Admins can always use API keys",
				});
			}
			await refuseAgent(row.userId, "limited this way");
			await db
				.insert(abhashMemberMeta)
				.values({ memberId: row.id, apiKeysOff: !input.enabled })
				.onConflictDoUpdate({
					target: abhashMemberMeta.memberId,
					set: { apiKeysOff: !input.enabled },
				});
			await audit(ctx, {
				action: "update",
				resourceType: "user",
				resourceId: row.userId,
				metadata: { apiKeys: input.enabled },
			});
			return true;
		}),

	/**
	 * Server-side so it always acts on the caller's active organization; the
	 * Better Auth client call depended on the session carrying one and failed
	 * with "No active organization" when it did not.
	 */
	remove: withPermission("member", "delete")
		.input(z.object({ memberId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const row = await targetMember(ctx, { memberId: input.memberId });
			// Removing only the membership would leave the agent and its keys behind.
			await refuseAgent(row.userId, "removed here (delete it instead)");
			const orgId = ctx.session.activeOrganizationId;
			// better-auth's own removeMember does this in a hook this path skips.
			await transferGitProvidersToOrganizationOwner(row.userId, orgId);
			await db.transaction(async (tx) => {
				const orgTeams = tx
					.select({ id: abhashTeam.id })
					.from(abhashTeam)
					.where(eq(abhashTeam.organizationId, orgId));
				await tx
					.delete(abhashTeamMember)
					.where(
						and(
							eq(abhashTeamMember.userId, row.userId),
							inArray(abhashTeamMember.teamId, orgTeams),
						),
					);
				await tx
					.delete(abhashRoleBinding)
					.where(
						and(
							eq(abhashRoleBinding.organizationId, orgId),
							eq(abhashRoleBinding.subjectType, "user"),
							eq(abhashRoleBinding.subjectId, row.userId),
						),
					);
				await tx.delete(member).where(eq(member.id, row.id));
				// Their open sessions must not keep this organization active.
				await tx
					.update(session)
					.set({ activeOrganizationId: null })
					.where(
						and(
							eq(session.userId, row.userId),
							eq(session.activeOrganizationId, orgId),
						),
					);
			});
			// An account in no organization can only sign in to an empty
			// dashboard, and a new invitation to it would ask for its old
			// password and two-factor, so it goes too.
			let accountDeleted = false;
			let accountError: string | null = null;
			if ((await otherMemberships(row.userId, orgId)).length === 0) {
				await deleteAccountWithoutOrganization(row.userId)
					.then(() => {
						accountDeleted = true;
					})
					.catch((error: Error) => {
						console.error(
							"Deleting the removed member's account failed",
							error,
						);
						accountError = error.message;
					});
			}
			await audit(ctx, {
				action: "delete",
				resourceType: "user",
				resourceId: row.userId,
				metadata: { removedFromOrganization: orgId, accountDeleted },
			});
			return { accountDeleted, accountError };
		}),

	/** Removes their authenticator app (and passkeys when asked) and signs them out. */
	resetTwoFactor: adminProcedure
		.use(requireSensitiveVerification)
		.input(z.object({ memberId: z.string(), passkeys: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			const row = await targetMember(ctx, { memberId: input.memberId });
			await refuseAgent(row.userId, "given a sign-in reset");
			await assertAccountOnlyHere(row.userId, ctx.session.activeOrganizationId);
			const result = await resetSecondFactors(row.userId, {
				passkeys: input.passkeys,
			});
			await audit(ctx, {
				action: "update",
				resourceType: "user",
				resourceId: row.userId,
				metadata: { twoFactorReset: result },
			});
			return result;
		}),

	/** A one-time link to /reset-password the admin hands over, valid for 24 hours. */
	passwordResetLink: adminProcedure
		.use(requireSensitiveVerification)
		.input(z.object({ memberId: z.string(), signOut: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			const row = await targetMember(ctx, { memberId: input.memberId });
			await refuseAgent(row.userId, "given a password reset");
			await assertAccountOnlyHere(row.userId, ctx.session.activeOrganizationId);
			const link = await createPasswordResetToken(row.userId);
			if (input.signOut) await signOutEverywhere(row.userId);
			await audit(ctx, {
				action: "update",
				resourceType: "user",
				resourceId: row.userId,
				metadata: { passwordResetLink: true, signedOut: input.signOut },
			});
			return link;
		}),

	signOutEverywhere: adminProcedure
		.input(z.object({ memberId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const row = await targetMember(ctx, { memberId: input.memberId });
			await refuseAgent(row.userId, "signed out (pause it instead)");
			const sessions = await signOutEverywhere(row.userId);
			await audit(ctx, {
				action: "update",
				resourceType: "user",
				resourceId: row.userId,
				metadata: { signedOutSessions: sessions },
			});
			return { sessions };
		}),

	/**
	 * For a pending invitation whose email already has an account in no
	 * organization: delete that account so the invite creates a fresh one, or
	 * reset its sign-in so they can use it again.
	 */
	leftoverAccount: adminProcedure
		.use(requireSensitiveVerification)
		.input(
			z.object({
				invitationId: z.string(),
				action: z.enum(["delete", "reset"]),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const account = await findLeftoverAccount({
				invitationId: input.invitationId,
				organizationId: ctx.session.activeOrganizationId,
			});
			await refuseAgent(account.id, "changed from an invitation");
			if (input.action === "delete") {
				await deleteAccountWithoutOrganization(account.id);
				await audit(ctx, {
					action: "delete",
					resourceType: "user",
					resourceId: account.id,
					metadata: { leftoverAccountDeleted: true },
				});
				return { deleted: true as const };
			}
			await resetSecondFactors(account.id, { passkeys: true });
			const link = await createPasswordResetToken(account.id);
			await audit(ctx, {
				action: "update",
				resourceType: "user",
				resourceId: account.id,
				metadata: { leftoverAccountReset: true },
			});
			return { deleted: false as const, ...link };
		}),

	/** Hands the organization to another member; the old owner becomes an admin. */
	transferOwnership: protectedProcedure
		.input(z.object({ memberId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			ownerOnly(ctx.user.role);
			const orgId = ctx.session.activeOrganizationId;
			const next = await db.query.member.findFirst({
				where: and(
					eq(member.id, input.memberId),
					eq(member.organizationId, orgId),
				),
				with: { user: { columns: { banned: true, email: true } } },
			});
			if (!next) throw notFound("Member");
			// An organization must be owned by a person: nobody can sign in as an
			// agent to hand it back.
			await refuseAgent(next.userId, "made the owner");
			if (next.userId === ctx.user.id) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "You already own this organization",
				});
			}
			const suspended = await db.query.abhashUserSuspension.findFirst({
				where: (s, { eq }) => eq(s.userId, next.userId),
			});
			if (suspended || next.user.banned) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Reactivate this member before making them the owner",
				});
			}
			if (await externalForMember(next.id)) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Make this member internal before making them the owner",
				});
			}
			await db.transaction(async (tx) => {
				await tx
					.update(member)
					.set({ role: "admin" })
					.where(
						and(
							eq(member.organizationId, orgId),
							eq(member.userId, ctx.user.id),
						),
					);
				await tx
					.update(member)
					.set({ role: "owner" })
					.where(eq(member.id, next.id));
				await tx
					.update(organization)
					.set({ ownerId: next.userId })
					.where(eq(organization.id, orgId));
			});
			await audit(ctx, {
				action: "update",
				resourceType: "organization",
				resourceId: orgId,
				metadata: { ownerFrom: ctx.user.id, ownerTo: next.userId },
			});
			await notifyRoleChanged(orgId, {
				email: next.user.email,
				before: next.role,
				after: "owner",
				by: ctx.user.email,
			}).catch(() => 0);
			return true;
		}),
});

const twoFactorRouter = createTRPCRouter({
	/** The caller's own state; reachable while setup is still required. */
	status: protectedProcedure.query(async ({ ctx }) => {
		const [required, factors, mustSetUp] = await Promise.all([
			isTwoFactorRequired(ctx.session.activeOrganizationId),
			secondFactorsOf(ctx.user.id),
			needsTwoFactorSetup({
				user: ctx.user,
				session: ctx.session,
				apiKey: !!ctx.req?.headers?.["x-api-key"],
			}),
		]);
		return {
			required,
			totp: factors.totp,
			passkey: factors.passkey,
			mustSetUp,
		};
	}),

	setRequired: protectedProcedure
		.use(requireSensitiveVerification)
		.input(z.object({ enabled: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			ownerOnly(ctx.user.role);
			if (
				input.enabled &&
				!hasSecondFactor(await secondFactorsOf(ctx.user.id))
			) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Set up two-factor for your own account first",
				});
			}
			const orgId = ctx.session.activeOrganizationId;
			await setTwoFactorRequired(orgId, input.enabled, ctx.user.id);
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceName: "require-two-factor",
				metadata: { enabled: input.enabled },
			});
			return { enabled: input.enabled };
		}),
});

/** Projects with their environments and services, for naming scopes. */
const loadProjectTree = async (organizationId: string, projectId?: string) => {
	const projectRows = await db.query.projects.findMany({
		where: projectId
			? and(
					eq(projects.organizationId, organizationId),
					eq(projects.projectId, projectId),
				)
			: eq(projects.organizationId, organizationId),
		columns: { projectId: true, name: true },
		with: {
			environments: {
				columns: { environmentId: true, name: true },
				with: {
					applications: { columns: { applicationId: true, name: true } },
					compose: { columns: { composeId: true, name: true } },
					postgres: { columns: { postgresId: true, name: true } },
					mysql: { columns: { mysqlId: true, name: true } },
					mariadb: { columns: { mariadbId: true, name: true } },
					mongo: { columns: { mongoId: true, name: true } },
					redis: { columns: { redisId: true, name: true } },
					libsql: { columns: { libsqlId: true, name: true } },
				},
			},
		},
		orderBy: (p, { asc }) => [asc(p.name)],
	});
	return projectRows.map((p) => ({
		id: p.projectId,
		name: p.name,
		environments: p.environments.map((e) => ({
			id: e.environmentId,
			name: e.name,
			services: [
				...e.applications.map((s) => ({
					id: s.applicationId,
					name: s.name,
					type: "application",
				})),
				...e.compose.map((s) => ({
					id: s.composeId,
					name: s.name,
					type: "compose",
				})),
				...e.postgres.map((s) => ({
					id: s.postgresId,
					name: s.name,
					type: "postgres",
				})),
				...e.mysql.map((s) => ({
					id: s.mysqlId,
					name: s.name,
					type: "mysql",
				})),
				...e.mariadb.map((s) => ({
					id: s.mariadbId,
					name: s.name,
					type: "mariadb",
				})),
				...e.mongo.map((s) => ({
					id: s.mongoId,
					name: s.name,
					type: "mongo",
				})),
				...e.redis.map((s) => ({
					id: s.redisId,
					name: s.name,
					type: "redis",
				})),
				...e.libsql.map((s) => ({
					id: s.libsqlId,
					name: s.name,
					type: "libsql",
				})),
			],
		})),
	}));
};

export const abhashAccessRouter = createTRPCRouter({
	status: protectedProcedure.query(async () => ({
		rbacV2: await rbacV2Enabled(),
		flagsApplied: await isFlagEnabled("rbac.v2.flags"),
	})),

	/** Who gains or loses what when the pending switch is applied. */
	preview: adminProcedure.query(({ ctx }) =>
		previewAccessChange(ctx.session.activeOrganizationId),
	),

	setEnabled: adminProcedure
		.input(z.object({ enabled: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			ownerOnly(ctx.user.role);
			const mirrored = await switchRbacV2(input.enabled, ctx.user.id);
			await audit(ctx, {
				action: "update",
				resourceType: "featureFlag",
				resourceName: "rbac.v2",
				metadata: { enabled: input.enabled, mirroredMembers: mirrored },
			});
			return { enabled: input.enabled, mirroredMembers: mirrored };
		}),

	/**
	 * Makes the permission flags follow role bindings on an install that
	 * turned the engine on before they did (see FORK.md, R5).
	 */
	applyFlags: adminProcedure.mutation(async ({ ctx }) => {
		ownerOnly(ctx.user.role);
		if (!(await rbacV2Enabled())) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "Turn on per-project access first",
			});
		}
		const preview = await previewAccessChange(ctx.session.activeOrganizationId);
		await setSetting("rbac.v2.flags", true, ctx.user.id);
		await audit(ctx, {
			action: "update",
			resourceType: "featureFlag",
			resourceName: "rbac.v2.flags",
			metadata: { enabled: true, changedMembers: preview.members.length },
		});
		return { changedMembers: preview.members.length };
	}),

	/** Everyone who can reach a project, and through which grant. */
	projectAccess: withPermission("member", "read")
		.input(z.object({ projectId: z.string() }))
		.query(async ({ ctx, input }) => {
			const orgId = ctx.session.activeOrganizationId;
			const [project] = await loadProjectTree(orgId, input.projectId);
			if (!project) throw notFound("Project");
			const names = new Map<string, string>([
				[`project:${project.id}`, project.name],
			]);
			for (const e of project.environments) {
				names.set(`environment:${e.id}`, e.name);
				for (const svc of e.services) {
					names.set(`service:${svc.id}`, `${e.name} / ${svc.name}`);
				}
			}
			const [rows, teams, bindingRows, engine] = await Promise.all([
				db.query.member.findMany({
					where: eq(member.organizationId, orgId),
					with: {
						user: {
							columns: {
								id: true,
								firstName: true,
								lastName: true,
								email: true,
								image: true,
							},
						},
					},
				}),
				db.query.abhashTeam.findMany({
					where: eq(abhashTeam.organizationId, orgId),
					columns: { id: true, name: true },
					with: { members: { columns: { userId: true } } },
				}),
				db.query.abhashRoleBinding.findMany({
					where: eq(abhashRoleBinding.organizationId, orgId),
					orderBy: (b, { asc }) => [asc(b.createdAt)],
				}),
				rbacV2Enabled(),
			]);
			const people = new Map(
				rows.map((r) => [
					r.userId,
					{
						userId: r.userId,
						name: displayName(r.user),
						email: r.user.email,
						image: r.user.image,
						role: r.role,
					},
				]),
			);
			const teamById = new Map(teams.map((t) => [t.id, t]));
			const owners = await orgOwnerIds(orgId);
			const fixedFor = (b: { subjectType: string; subjectId: string }) => {
				if (b.subjectType !== "user") return null;
				if (owners.has(b.subjectId)) return "owner" as const;
				return b.subjectId === ctx.user.id ? ("self" as const) : null;
			};
			const grants = bindingRows
				.filter(
					(b) =>
						b.scopeType === "organization" ||
						names.has(`${b.scopeType}:${b.scopeId}`),
				)
				.map((b) => {
					const team =
						b.subjectType === "team" ? teamById.get(b.subjectId) : null;
					const person =
						b.subjectType === "user" ? people.get(b.subjectId) : null;
					return {
						id: b.id,
						subjectType: b.subjectType,
						subjectId: b.subjectId,
						subjectName: team?.name ?? person?.name ?? "",
						subjectEmail: person?.email ?? null,
						teamSize: team?.members.length ?? null,
						role: b.role,
						scopeType: b.scopeType,
						scopeId: b.scopeId,
						scopeName:
							b.scopeType === "organization"
								? "Every project"
								: (names.get(`${b.scopeType}:${b.scopeId}`) ?? ""),
						inherit: b.inherit,
						source: b.source,
						// Shown without a remove control; the bindings router refuses it too.
						fixed: fixedFor(b),
					};
				})
				.filter((g) => g.subjectName || g.subjectEmail);
			// The owner reaches all of it, so one fixed row says enough.
			const ownerShown = new Set<string>();
			const visibleGrants = grants.filter((g) => {
				if (g.fixed !== "owner") return true;
				if (ownerShown.has(g.subjectId)) return false;
				ownerShown.add(g.subjectId);
				return true;
			});
			return {
				engine,
				project: { id: project.id, name: project.name },
				admins: rows
					.filter((r) => r.role === "owner" || r.role === "admin")
					.map((r) => people.get(r.userId)!),
				grants: visibleGrants,
				// What the legacy engine reads while per-project access is off.
				legacy: engine
					? []
					: rows
							.filter(
								(r) =>
									r.role !== "owner" &&
									r.role !== "admin" &&
									r.accessedProjects.includes(project.id),
							)
							.map((r) => people.get(r.userId)!),
			};
		}),

	roles: withPermission("member", "read").query(async ({ ctx }) => {
		const custom = await db.query.organizationRole.findMany({
			where: eq(
				organizationRole.organizationId,
				ctx.session.activeOrganizationId,
			),
			columns: { role: true },
		});
		const customNames = new Set(custom.map((c) => c.role));
		// A custom role with a built-in's name takes its place (see loadRole).
		return [
			...Object.entries(BINDING_ROLES)
				.filter(([key]) => !customNames.has(key))
				.map(([key, value]) => ({
					role: key,
					label: value.label,
					builtin: true,
				})),
			...[...customNames].map((role) => ({
				role,
				label: role,
				builtin: false,
			})),
		];
	}),

	scopes: adminProcedure.query(async ({ ctx }) => {
		const orgId = ctx.session.activeOrganizationId;
		const [projectTree, servers, providers] = await Promise.all([
			loadProjectTree(orgId),
			db.query.server.findMany({
				where: eq(server.organizationId, orgId),
				columns: { serverId: true, name: true, reserved: true },
			}),
			db.query.gitProvider.findMany({
				where: eq(gitProvider.organizationId, orgId),
				columns: { gitProviderId: true, name: true, providerType: true },
			}),
		]);
		return {
			projects: projectTree,
			servers: servers.map((s) => ({
				id: s.serverId,
				name: s.name,
				reserved: s.reserved,
			})),
			gitProviders: providers.map((g) => ({
				id: g.gitProviderId,
				name: g.name,
				type: g.providerType,
			})),
		};
	}),

	explain: adminProcedure
		.input(
			z.object({
				userId: z.string(),
				scopeType: scopeType.exclude(["organization"]),
				scopeId: z.string(),
			}),
		)
		.query(async ({ ctx, input }) =>
			explainAccess(input.userId, ctx.session.activeOrganizationId, {
				type: input.scopeType,
				id: input.scopeId,
			}),
		),

	teams: teamsRouter,
	bindings: bindingsRouter,
	members: membersRouter,
	emailPolicy: emailPolicyRouter,
	twoFactor: twoFactorRouter,
});
