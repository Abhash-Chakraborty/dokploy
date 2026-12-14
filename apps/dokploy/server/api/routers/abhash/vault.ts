import { db } from "@dokploy/server/db";
import {
	abhashSecret,
	abhashSecretUsage,
	account,
	applications,
	compose,
	environments,
	libsql,
	mariadb,
	mongo,
	mysql,
	postgres,
	projects,
	redis,
} from "@dokploy/server/db/schema";
import { enqueueJobForActor } from "@dokploy/server/services/abhash/agents";
import {
	getSetting,
	isFlagEnabled,
	setSetting,
} from "@dokploy/server/services/abhash/flags";
import { listOrganizationChannels } from "@dokploy/server/services/abhash/notify";
import {
	convertCredentials,
	createKeyring,
	createSecret,
	emitVaultChange,
	explainVariables,
	exportRecoveryKit,
	findSecretReferences,
	getOrganizationVariables,
	hasKeyring,
	importRecoveryKit,
	isUnusedSecret,
	keyringIds,
	listSecretVersions,
	readSecretValue,
	restoreSecretVersion,
	rotateMasterKey,
	SECRET_NAME,
	type SecretReference,
	secretUsages,
	setCredentialEncryptionEnabled,
	setOrganizationVariables,
	setSecretValue,
} from "@dokploy/server/services/abhash/vault";
import {
	accessIsRestricted,
	allowsRight,
	effectiveSecretRight,
	type SecretAccess,
	type SecretRight,
} from "@dokploy/server/services/abhash/vault/access";
import {
	getReminderSettings,
	rotationDueAt,
	secretStatus,
	setReminderSettings,
} from "@dokploy/server/services/abhash/vault/reminders";
import { findMemberByUserId } from "@dokploy/server/services/permission";
import { TRPCError } from "@trpc/server";
import bcrypt from "bcrypt";
import { parse } from "dotenv";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/api/utils/audit";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
	withPermission,
} from "../../trpc";

type Ctx = {
	user: { id: string; role: string; email: string };
	session: { activeOrganizationId: string };
};

const accessSubject = z.object({
	type: z.enum(["user", "role", "project"]),
	id: z.string().min(1),
});

const scopeInput = z.object({
	scopeType: z.enum(["organization", "project", "environment"]),
	scopeId: z.string().optional(),
});

const isAdmin = (ctx: Ctx) =>
	ctx.user.role === "owner" || ctx.user.role === "admin";

const ownerOnly = (ctx: Ctx) => {
	if (ctx.user.role !== "owner") {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: "Only the organization owner can do this",
		});
	}
};

const asTrpc = (error: unknown) =>
	new TRPCError({
		code: "BAD_REQUEST",
		message: error instanceof Error ? error.message : String(error),
	});

/** Scopes the caller may read or write secrets in. */
const reachableScopes = async (ctx: Ctx) => {
	const organizationId = ctx.session.activeOrganizationId;
	if (isAdmin(ctx)) return "all" as const;
	const me = await findMemberByUserId(ctx.user.id, organizationId);
	const projectIds = me?.accessedProjects ?? [];
	const environmentIds = me?.accessedEnvironments ?? [];
	// Environments the member reaches through a project they can see.
	const inherited = projectIds.length
		? await db.query.environments.findMany({
				where: inArray(environments.projectId, projectIds),
				columns: { environmentId: true },
			})
		: [];
	return {
		projectIds,
		environmentIds: [
			...new Set([...environmentIds, ...inherited.map((e) => e.environmentId)]),
		],
	};
};

const resolveScope = async (
	ctx: Ctx,
	input: z.infer<typeof scopeInput>,
	write: boolean,
) => {
	const organizationId = ctx.session.activeOrganizationId;
	if (input.scopeType === "organization") {
		if (write && !isAdmin(ctx)) {
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "Only admins can add organization-wide secrets",
			});
		}
		return organizationId;
	}
	const scopeId = input.scopeId;
	if (!scopeId) {
		throw new TRPCError({ code: "BAD_REQUEST", message: "Pick a scope" });
	}
	const owner =
		input.scopeType === "project"
			? await db.query.projects.findFirst({
					where: and(
						eq(projects.projectId, scopeId),
						eq(projects.organizationId, organizationId),
					),
					columns: { projectId: true },
				})
			: await db.query.environments.findFirst({
					where: eq(environments.environmentId, scopeId),
					with: { project: { columns: { organizationId: true } } },
				});
	const belongs =
		input.scopeType === "project"
			? !!owner
			: (owner as { project?: { organizationId: string } } | undefined)?.project
					?.organizationId === organizationId;
	if (!belongs) {
		throw new TRPCError({ code: "NOT_FOUND", message: "Scope not found" });
	}
	const reachable = await reachableScopes(ctx);
	if (reachable !== "all") {
		const ok =
			input.scopeType === "project"
				? reachable.projectIds.includes(scopeId)
				: reachable.environmentIds.includes(scopeId);
		if (!ok) {
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "No access to that scope",
			});
		}
	}
	return scopeId;
};

const inReach = (
	reachable: Awaited<ReturnType<typeof reachableScopes>>,
	secret: { scopeType: string; scopeId: string },
) =>
	reachable === "all" ||
	secret.scopeType === "organization" ||
	(secret.scopeType === "project"
		? reachable.projectIds.includes(secret.scopeId)
		: reachable.environmentIds.includes(secret.scopeId));

const rightOn = (
	ctx: Ctx,
	reachable: Awaited<ReturnType<typeof reachableScopes>>,
	secret: { scopeType: string; scopeId: string; access: SecretAccess },
) =>
	effectiveSecretRight(secret.access, {
		userId: ctx.user.id,
		role: ctx.user.role,
		admin: isAdmin(ctx),
		inScope: inReach(reachable, secret),
		projectIds: reachable === "all" ? [] : reachable.projectIds,
	});

const visibleSecret = async (
	ctx: Ctx,
	id: string,
	need: SecretRight = "use",
) => {
	const secret = await db.query.abhashSecret.findFirst({
		where: and(
			eq(abhashSecret.id, id),
			eq(abhashSecret.organizationId, ctx.session.activeOrganizationId),
		),
	});
	if (!secret) {
		throw new TRPCError({ code: "NOT_FOUND", message: "Secret not found" });
	}
	const right = rightOn(ctx, await reachableScopes(ctx), secret);
	if (!right) {
		throw new TRPCError({ code: "NOT_FOUND", message: "Secret not found" });
	}
	if (!allowsRight(right, need)) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: `This secret's access list doesn't let you ${need === "manage" ? "change" : "read"} it`,
		});
	}
	return secret;
};

/** Revealing a value asks for the password again, and is always audited. */
const assertPassword = async (ctx: Ctx, password: string) => {
	const credential = await db.query.account.findFirst({
		where: and(
			eq(account.userId, ctx.user.id),
			eq(account.providerId, "credential"),
		),
		columns: { password: true },
	});
	const hash = credential?.password;
	if (!hash) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message:
				"Revealing a value needs a password on this account; owners signing in with SSO can export a recovery kit instead",
		});
	}
	// Dokploy hashes passwords with bcrypt (see lib/auth.ts), not Better
	// Auth's default hasher.
	if (!bcrypt.compareSync(password, hash)) {
		throw new TRPCError({ code: "FORBIDDEN", message: "Wrong password" });
	}
};

const canSeeReference = (
	reachable: Awaited<ReturnType<typeof reachableScopes>>,
	reference: SecretReference,
) =>
	reachable === "all" ||
	reference.type === "organization" ||
	(!!reference.projectId &&
		reachable.projectIds.includes(reference.projectId)) ||
	(!!reference.environmentId &&
		reachable.environmentIds.includes(reference.environmentId));

const SERVICE_TABLES = {
	application: [applications, "applicationId"],
	compose: [compose, "composeId"],
	postgres: [postgres, "postgresId"],
	mysql: [mysql, "mysqlId"],
	mariadb: [mariadb, "mariadbId"],
	mongo: [mongo, "mongoId"],
	redis: [redis, "redisId"],
	libsql: [libsql, "libsqlId"],
} as const;

const serviceTypes = Object.keys(SERVICE_TABLES) as [
	keyof typeof SERVICE_TABLES,
	...(keyof typeof SERVICE_TABLES)[],
];

export const abhashVaultRouter = createTRPCRouter({
	status: protectedProcedure.query(async ({ ctx }) => ({
		enabled: await isFlagEnabled("vault.enabled"),
		keyReady: hasKeyring(),
		keyIds: isAdmin(ctx) ? keyringIds() : [],
		canReveal: ctx.user.role === "owner",
		credentialsEncrypted: await getSetting("vault.encryptCredentials", false),
	})),

	/**
	 * Encrypts the credentials upstream stores in plain text (SSH keys, S3
	 * keys, registry and git tokens, database passwords). Switching it off
	 * converts them back, which is what keeps a rollback to the previous
	 * image possible.
	 */
	setCredentialEncryption: adminProcedure
		.input(z.object({ enabled: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			ownerOnly(ctx);
			await audit(ctx, {
				action: "update",
				resourceType: "featureFlag",
				resourceName: "vault.encryptCredentials",
				metadata: input,
			});
			if (await isFlagEnabled("jobs.enabled")) {
				const queued = await enqueueJobForActor(
					"vault.convert-credentials",
					{ enabled: input.enabled },
					{
						actor: ctx.actor ?? {
							type: "user",
							id: ctx.user.id,
							name: ctx.user.email,
						},
						organizationId: ctx.session.activeOrganizationId,
					},
				).catch(() => null);
				if (queued?.job) return { jobId: queued.job.id, changed: null };
			}
			const changed = await setCredentialEncryptionEnabled(
				input.enabled,
				ctx.user.id,
			);
			return { jobId: null, changed };
		}),

	/** Re-runs the conversion, for rows written while it was interrupted. */
	reconvertCredentials: adminProcedure.mutation(async ({ ctx }) => {
		ownerOnly(ctx);
		const enabled = await getSetting("vault.encryptCredentials", false);
		return {
			changed: await convertCredentials(enabled ? "encrypt" : "decrypt"),
		};
	}),

	setEnabled: adminProcedure
		.input(z.object({ enabled: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			ownerOnly(ctx);
			if (input.enabled) createKeyring();
			await setSetting("vault.enabled", input.enabled, ctx.user.id);
			await audit(ctx, {
				action: "update",
				resourceType: "featureFlag",
				resourceName: "vault.enabled",
				metadata: input,
			});
			return { keyReady: hasKeyring() };
		}),

	exportRecoveryKit: adminProcedure
		.input(z.object({ passphrase: z.string().min(12).max(256) }))
		.mutation(async ({ ctx, input }) => {
			ownerOnly(ctx);
			await audit(ctx, {
				action: "create",
				resourceType: "security",
				resourceName: "vault-recovery-kit",
			});
			try {
				return exportRecoveryKit(input.passphrase);
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	importRecoveryKit: adminProcedure
		.input(
			z.object({
				kit: z.string().max(100_000),
				passphrase: z.string().min(1).max(256),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			ownerOnly(ctx);
			try {
				const restored = importRecoveryKit(
					JSON.parse(input.kit),
					input.passphrase,
				);
				await audit(ctx, {
					action: "restore",
					resourceType: "security",
					resourceName: "vault-recovery-kit",
					metadata: { keyIds: restored },
				});
				return { keyIds: restored };
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	rotateKey: adminProcedure.mutation(async ({ ctx }) => {
		ownerOnly(ctx);
		try {
			const result = await rotateMasterKey();
			await audit(ctx, {
				action: "update",
				resourceType: "security",
				resourceName: "vault-master-key",
				metadata: result,
			});
			return result;
		} catch (error) {
			throw asTrpc(error);
		}
	}),

	list: protectedProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		const reachable = await reachableScopes(ctx);
		const secrets = (
			await db.query.abhashSecret.findMany({
				where: eq(abhashSecret.organizationId, organizationId),
				orderBy: [asc(abhashSecret.name)],
			})
		)
			.map((secret) => ({ secret, right: rightOn(ctx, reachable, secret) }))
			.filter((entry) => entry.right !== null);
		const { leadDays } = await getReminderSettings(organizationId);
		const references = await findSecretReferences(organizationId);
		const now = new Date();
		// Scope labels, so the table can show where a secret lives.
		const projectRows = await db.query.projects.findMany({
			where: eq(projects.organizationId, organizationId),
			columns: { projectId: true, name: true },
			with: {
				environments: { columns: { environmentId: true, name: true } },
			},
		});
		const labels = new Map<string, string>();
		for (const project of projectRows) {
			labels.set(project.projectId, project.name);
			for (const environment of project.environments) {
				labels.set(
					environment.environmentId,
					`${project.name} / ${environment.name}`,
				);
			}
		}
		return secrets.map(({ secret, right }) => {
			const refs = references.get(secret.id) ?? [];
			return {
				...secret,
				myRight: right,
				scopeLabel:
					secret.scopeType === "organization"
						? "Organization"
						: (labels.get(secret.scopeId) ?? "Unknown"),
				status: secretStatus(secret, now, leadDays),
				rotationDueAt: rotationDueAt(secret),
				referenceCount: refs.length,
				unused: isUnusedSecret(secret, refs.length, now),
			};
		});
	}),

	/** Where a secret is referenced now, and where deploys last resolved it. */
	usage: protectedProcedure
		.input(z.object({ id: z.string() }))
		.query(async ({ ctx, input }) => {
			const secret = await visibleSecret(ctx, input.id);
			const reachable = await reachableScopes(ctx);
			const references = (
				(await findSecretReferences(ctx.session.activeOrganizationId)).get(
					secret.id,
				) ?? []
			).filter((reference) => canSeeReference(reachable, reference));
			const resolved = await db.query.abhashSecretUsage.findMany({
				where: eq(abhashSecretUsage.secretId, secret.id),
			});
			const environmentRows = resolved.length
				? await db.query.environments.findMany({
						where: inArray(
							environments.environmentId,
							resolved.map((r) => r.environmentId),
						),
						columns: { environmentId: true, name: true },
						with: { project: { columns: { name: true } } },
					})
				: [];
			const label = new Map(
				environmentRows.map((e) => [
					e.environmentId,
					`${e.project.name} / ${e.name}`,
				]),
			);
			return {
				references,
				resolveCount: secret.resolveCount,
				lastUsedAt: secret.lastUsedAt,
				environments: resolved
					.map((r) => ({
						environmentId: r.environmentId,
						label: label.get(r.environmentId) ?? "Deleted environment",
						lastUsedAt: r.lastUsedAt,
						resolveCount: r.resolveCount,
					}))
					.sort((a, b) => b.lastUsedAt.getTime() - a.lastUsedAt.getTime()),
			};
		}),

	/** Secrets a service in this project or environment can reference. */
	forScope: protectedProcedure
		.input(
			z.object({
				projectId: z.string().optional(),
				environmentId: z.string().optional(),
			}),
		)
		.query(async ({ ctx, input }) => {
			if (!(await isFlagEnabled("vault.enabled"))) {
				return { enabled: false, secrets: [] };
			}
			const organizationId = ctx.session.activeOrganizationId;
			const reachable = await reachableScopes(ctx);
			const scopes = [
				eq(abhashSecret.scopeType, "organization"),
				...(input.projectId &&
				(reachable === "all" || reachable.projectIds.includes(input.projectId))
					? [
							and(
								eq(abhashSecret.scopeType, "project"),
								eq(abhashSecret.scopeId, input.projectId),
							),
						]
					: []),
				...(input.environmentId &&
				(reachable === "all" ||
					reachable.environmentIds.includes(input.environmentId))
					? [
							and(
								eq(abhashSecret.scopeType, "environment"),
								eq(abhashSecret.scopeId, input.environmentId),
							),
						]
					: []),
			];
			const rows = (
				await db.query.abhashSecret.findMany({
					where: and(
						eq(abhashSecret.organizationId, organizationId),
						or(...scopes),
					),
					orderBy: [asc(abhashSecret.name)],
				})
			).filter((row) => rightOn(ctx, reachable, row) !== null);
			const rank = { environment: 0, project: 1, organization: 2 } as const;
			const winners = new Map<string, (typeof rows)[number]>();
			for (const row of rows) {
				const current = winners.get(row.name);
				if (!current || rank[row.scopeType] < rank[current.scopeType]) {
					winners.set(row.name, row);
				}
			}
			const { leadDays } = await getReminderSettings(organizationId);
			const now = new Date();
			return {
				enabled: true,
				secrets: [...winners.values()].map((row) => ({
					id: row.id,
					name: row.name,
					description: row.description,
					scopeType: row.scopeType,
					status: secretStatus(row, now, leadDays),
				})),
			};
		}),

	markRotated: protectedProcedure
		.input(z.object({ id: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const secret = await visibleSecret(ctx, input.id, "manage");
			await db
				.update(abhashSecret)
				.set({
					rotatedAt: new Date(),
					reminders: {},
					updatedBy: ctx.user.id,
					updatedAt: new Date(),
				})
				.where(eq(abhashSecret.id, secret.id));
			await audit(ctx, {
				action: "update",
				resourceType: "secret",
				resourceId: secret.id,
				resourceName: secret.name,
				metadata: { note: "Marked rotated" },
			});
			return true;
		}),

	reminderSettings: protectedProcedure.query(async ({ ctx }) => {
		const organizationId = ctx.session.activeOrganizationId;
		return {
			settings: await getReminderSettings(organizationId),
			jobsEnabled: await isFlagEnabled("jobs.enabled"),
			channels: isAdmin(ctx)
				? await listOrganizationChannels(organizationId)
				: [],
		};
	}),

	setReminderSettings: adminProcedure
		.input(
			z.object({
				leadDays: z.number().int().min(1).max(90),
				notificationIds: z.array(z.string()).max(50),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await setReminderSettings(
				ctx.session.activeOrganizationId,
				input,
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "settings",
				resourceName: "vault.reminders",
				metadata: input,
			});
			return true;
		}),

	organizationVariables: protectedProcedure.query(async ({ ctx }) => {
		const env = await getOrganizationVariables(
			ctx.session.activeOrganizationId,
		);
		// Members reference these by name; only admins see the values.
		return isAdmin(ctx)
			? { canEdit: true, env, keys: Object.keys(parse(env)) }
			: { canEdit: false, env: null, keys: Object.keys(parse(env)) };
	}),

	setOrganizationVariables: adminProcedure
		.input(z.object({ env: z.string().max(256 * 1024) }))
		.mutation(async ({ ctx, input }) => {
			await setOrganizationVariables(
				ctx.session.activeOrganizationId,
				input.env,
				ctx.user.id,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "organization",
				resourceName: "Organization variables",
				metadata: { keys: Object.keys(parse(input.env)) },
			});
			return true;
		}),

	/**
	 * Each variable a service gets, where its value comes from and whether
	 * it is secret. Vault and provider values are never fetched here.
	 */
	preview: withPermission("envVars", "read")
		.input(
			z.object({
				serviceType: z.enum(serviceTypes),
				serviceId: z.string().min(1),
			}),
		)
		.query(async ({ ctx, input }) => {
			const [table, idColumn] = SERVICE_TABLES[input.serviceType];
			const [row] = await db
				.select()
				.from(table)
				.where(
					eq(
						(table as typeof applications)[idColumn as "applicationId"],
						input.serviceId,
					),
				)
				.limit(1);
			const service = row as
				| { env: string | null; environmentId: string }
				| undefined;
			if (!service) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Service not found",
				});
			}
			const environment = await db.query.environments.findFirst({
				where: eq(environments.environmentId, service.environmentId),
				with: { project: true },
			});
			if (
				!environment ||
				environment.project.organizationId !== ctx.session.activeOrganizationId
			) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Service not found",
				});
			}
			const reachable = await reachableScopes(ctx);
			if (
				reachable !== "all" &&
				!reachable.projectIds.includes(environment.projectId) &&
				!reachable.environmentIds.includes(environment.environmentId)
			) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Service not found",
				});
			}
			return explainVariables({
				service: service.env ?? "",
				environment: environment.env,
				project: environment.project.env,
				organization: await getOrganizationVariables(
					ctx.session.activeOrganizationId,
				),
			});
		}),

	scopes: protectedProcedure.query(async ({ ctx }) => {
		const reachable = await reachableScopes(ctx);
		const rows = await db.query.projects.findMany({
			where: eq(projects.organizationId, ctx.session.activeOrganizationId),
			columns: { projectId: true, name: true },
			with: { environments: { columns: { environmentId: true, name: true } } },
		});
		return rows
			.filter(
				(p) =>
					reachable === "all" || reachable.projectIds.includes(p.projectId),
			)
			.map((p) => ({
				projectId: p.projectId,
				name: p.name,
				environments: p.environments,
			}));
	}),

	create: protectedProcedure
		.input(
			z.object({
				name: z.string().trim().regex(SECRET_NAME, "Use UPPER_SNAKE_CASE"),
				description: z.string().trim().max(500).default(""),
				value: z.string().min(1),
				tags: z.array(z.string().trim().min(1).max(40)).default([]),
				expiresAt: z.string().datetime().nullable().default(null),
				rotateEveryDays: z
					.number()
					.int()
					.min(1)
					.max(3650)
					.nullable()
					.default(null),
				scopeType: z.enum(["organization", "project", "environment"]),
				scopeId: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (!(await isFlagEnabled("vault.enabled"))) {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: "Turn the vault on first",
				});
			}
			const scopeId = await resolveScope(ctx, input, true);
			try {
				const secret = await createSecret({
					organizationId: ctx.session.activeOrganizationId,
					name: input.name,
					description: input.description,
					scopeType: input.scopeType,
					scopeId,
					tags: input.tags,
					value: input.value,
					expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
					rotateEveryDays: input.rotateEveryDays,
					userId: ctx.user.id,
				});
				await audit(ctx, {
					action: "create",
					resourceType: "secret",
					resourceId: secret.id,
					resourceName: secret.name,
					metadata: { scopeType: secret.scopeType, scopeId: secret.scopeId },
				});
				return { id: secret.id, name: secret.name };
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	update: protectedProcedure
		.input(
			z.object({
				id: z.string(),
				description: z.string().trim().max(500),
				tags: z.array(z.string().trim().min(1).max(40)),
				expiresAt: z.string().datetime().nullable(),
				rotateEveryDays: z.number().int().min(1).max(3650).nullable(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const secret = await visibleSecret(ctx, input.id, "manage");
			await db
				.update(abhashSecret)
				.set({
					description: input.description,
					tags: input.tags,
					expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
					rotateEveryDays: input.rotateEveryDays,
					updatedBy: ctx.user.id,
					updatedAt: new Date(),
				})
				.where(eq(abhashSecret.id, secret.id));
			emitVaultChange({
				organizationId: secret.organizationId,
				kind: "secret",
			});
			await audit(ctx, {
				action: "update",
				resourceType: "secret",
				resourceId: secret.id,
				resourceName: secret.name,
			});
			return true;
		}),

	setValue: protectedProcedure
		.input(z.object({ id: z.string(), value: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const secret = await visibleSecret(ctx, input.id, "manage");
			try {
				const version = await setSecretValue(secret, input.value, ctx.user.id);
				await audit(ctx, {
					action: "update",
					resourceType: "secret",
					resourceId: secret.id,
					resourceName: secret.name,
					metadata: { version },
				});
				return { version };
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	versions: protectedProcedure
		.input(z.object({ id: z.string() }))
		.query(async ({ ctx, input }) => {
			const secret = await visibleSecret(ctx, input.id);
			return {
				versions: await listSecretVersions(secret.id),
				usages: await secretUsages(secret.id),
			};
		}),

	restoreVersion: protectedProcedure
		.input(z.object({ id: z.string(), version: z.number().int().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const secret = await visibleSecret(ctx, input.id, "manage");
			try {
				const version = await restoreSecretVersion(
					secret,
					input.version,
					ctx.user.id,
				);
				await audit(ctx, {
					action: "restore",
					resourceType: "secret",
					resourceId: secret.id,
					resourceName: secret.name,
					metadata: { restoredFrom: input.version, version },
				});
				return { version };
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	reveal: protectedProcedure
		.input(z.object({ id: z.string(), password: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const secret = await visibleSecret(ctx, input.id, "read");
			if (!accessIsRestricted(secret.access)) ownerOnly(ctx);
			await assertPassword(ctx, input.password);
			await audit(ctx, {
				action: "run",
				resourceType: "secret",
				resourceId: secret.id,
				resourceName: secret.name,
				metadata: { note: "Value revealed" },
			});
			try {
				return { value: await readSecretValue(secret) };
			} catch (error) {
				throw asTrpc(error);
			}
		}),

	setAccess: protectedProcedure
		.input(
			z.object({
				id: z.string(),
				access: z.object({
					use: z.array(accessSubject).max(100).default([]),
					read: z.array(accessSubject).max(100).default([]),
					manage: z.array(accessSubject).max(100).default([]),
				}),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const secret = await visibleSecret(ctx, input.id, "manage");
			const access: SecretAccess = input.access;
			const keepsManager =
				isAdmin(ctx) ||
				!accessIsRestricted(access) ||
				allowsRight(
					effectiveSecretRight(access, {
						userId: ctx.user.id,
						role: ctx.user.role,
						admin: false,
						inScope: true,
						projectIds: [],
					}),
					"manage",
				);
			if (!keepsManager) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						"Keep yourself on the manage list, or you lose access to this secret",
				});
			}
			await db
				.update(abhashSecret)
				.set({ access, updatedBy: ctx.user.id, updatedAt: new Date() })
				.where(eq(abhashSecret.id, secret.id));
			await audit(ctx, {
				action: "update",
				resourceType: "secret",
				resourceId: secret.id,
				resourceName: secret.name,
				metadata: {
					note: "Access list changed",
					use: access.use?.length ?? 0,
					read: access.read?.length ?? 0,
					manage: access.manage?.length ?? 0,
				},
			});
			return true;
		}),

	remove: adminProcedure
		.input(z.object({ id: z.string(), force: z.boolean().default(false) }))
		.mutation(async ({ ctx, input }) => {
			const secret = await visibleSecret(ctx, input.id);
			const usages = await secretUsages(secret.id);
			if (usages.length && !input.force) {
				throw new TRPCError({
					code: "PRECONDITION_FAILED",
					message: `${secret.name} was used by ${usages.length} environment(s) at the last deploy. Delete anyway to remove it.`,
				});
			}
			await db.delete(abhashSecret).where(eq(abhashSecret.id, secret.id));
			emitVaultChange({
				organizationId: secret.organizationId,
				kind: "secret",
			});
			await audit(ctx, {
				action: "delete",
				resourceType: "secret",
				resourceId: secret.id,
				resourceName: secret.name,
				metadata: { usages: usages.length },
			});
			return true;
		}),
});
