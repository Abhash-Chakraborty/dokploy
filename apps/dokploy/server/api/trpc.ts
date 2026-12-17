/**
 * YOU PROBABLY DON'T NEED TO EDIT THIS FILE, UNLESS:
 * 1. You want to modify request context (see Part 1).
 * 2. You want to create a new middleware or type of procedure (see Part 3).
 *
 * TL;DR - This is where all the tRPC server stuff is created and plugged in. The pieces you will
 * need to use are documented accordingly near the end.
 */

import { IS_CLOUD } from "@dokploy/server/constants";
// import { getServerAuthSession } from "@/server/auth";
import { db } from "@dokploy/server/db";
import { isInstanceOwner } from "@dokploy/server/index";
import type { statements } from "@dokploy/server/lib/access-control";
import {
	emitAuditEvent,
	isAuditStreamEnabled,
	redactAuditValue,
	requestAuditFields,
} from "@dokploy/server/lib/audit-stream";
import { validateRequest } from "@dokploy/server/lib/auth";
import {
	type Actor,
	checkKeyPolicy,
	redactForActor,
	redactSecrets,
	resolveActor,
} from "@dokploy/server/services/abhash/agents";
import {
	assertDevops,
	devopsAreaOf,
	devopsAreaOfError,
} from "@dokploy/server/services/abhash/devops";
import { isEntitled } from "@dokploy/server/services/abhash/entitlements";
import { maskEnvInRows } from "@dokploy/server/services/abhash/secrets/env-mask";
import {
	needsTwoFactorSetup,
	TWO_FACTOR_SETUP_MESSAGE,
	twoFactorGateAllows,
} from "@dokploy/server/services/abhash/two-factor-gate";
import {
	checkPermission,
	resolvePermissions,
} from "@dokploy/server/services/permission";
import {
	isSensitiveActionAllowed,
	SENSITIVE_VERIFICATION_REQUIRED,
} from "@dokploy/server/services/sensitive-action";
import type { OpenApiMeta } from "@dokploy/trpc-openapi";
import { initTRPC, TRPCError } from "@trpc/server";
import type { CreateNextContextOptions } from "@trpc/server/adapters/next";
import type { Session, User } from "better-auth";
import { nanoid } from "nanoid";
import superjson from "superjson";
import { ZodError } from "zod";
import { hasPlanAccess } from "@/server/utils/billing";
import { consume, rateLimitError } from "./rate-limit";
import { shouldAuditProcedure } from "./utils/audit";

type Resource = keyof typeof statements;
type ActionOf<R extends Resource> = (typeof statements)[R][number];

/**
 * 1. CONTEXT
 *
 * This section defines the "contexts" that are available in the backend API.
 *
 * These allow you to access things when processing a request, like the database, the session, etc.
 */

interface CreateContextOptions {
	user:
		| (User & {
				role: "member" | "admin" | "owner";
				ownerId: string;
				enableEnterpriseFeatures: boolean;
				isValidEnterpriseLicense: boolean;
		  })
		| null;
	session:
		| (Session & { activeOrganizationId: string; impersonatedBy?: string })
		| null;
	req: CreateNextContextOptions["req"];
	res: CreateNextContextOptions["res"];
	/** Absent for server-side rendering, which is always a signed-in person. */
	actor?: Actor;
}

/**
 * This helper generates the "internals" for a tRPC context. If you need to use it, you can export
 * it from here.
 *
 * Examples of things you may need it for:
 * - testing, so we don't have to mock Next.js' req/res
 * - tRPC's `createSSGHelpers`, where we don't have req/res
 *
 * @see https://create.t3.gg/en/usage/trpc#-serverapitrpcts
 */
const createInnerTRPCContext = (opts: CreateContextOptions) => {
	const base = {
		session: opts.session,
		db,
		req: opts.req,
		res: opts.res,
		user: opts.user,
	};
	// Server-side rendering builds a context without an actor; it is always
	// a signed-in person, so the key policy and redaction do not apply.
	return { ...base, actor: opts.actor } as typeof base & { actor?: Actor };
};

/**
 * This is the actual context you will use in your router. It will be used to process every request
 * that goes through your tRPC endpoint.
 *
 * @see https://trpc.io/docs/context
 */
export const createTRPCContext = async (opts: CreateNextContextOptions) => {
	const { req, res } = opts;

	// Get from the request
	const { session, user, ...rest } = (await validateRequest(req)) as Awaited<
		ReturnType<typeof validateRequest>
	> & { apiKey?: { id: string; name?: string | null } };

	return createInnerTRPCContext({
		req,
		res,
		actor: await resolveActor({ user, apiKey: rest.apiKey }),
		// @ts-ignore
		session: session
			? {
					...session,
					activeOrganizationId: session.activeOrganizationId || "",
				}
			: null,
		// @ts-expect-error
		user: user
			? {
					...user,
					email: user.email,
					role: user.role as "owner" | "member" | "admin",
					id: user.id,
					ownerId: user.ownerId,
				}
			: null,
	});
};

/**
 * 2. INITIALIZATION
 *
 * This is where the tRPC API is initialized, connecting the context and transformer. We also parse
 * ZodErrors so that you get type safety on the frontend if your procedure fails due to validation
 * errors on the backend.
 */

const t = initTRPC
	.meta<OpenApiMeta>()
	.context<typeof createTRPCContext>()
	.create({
		transformer: superjson,
		errorFormatter({ shape, error }) {
			return {
				...shape,
				data: {
					...shape.data,
					zodError:
						error.cause instanceof ZodError ? error.cause.flatten() : null,
					devopsArea: devopsAreaOfError(error.cause),
				},
			};
		},
	});

/**
 * 3. ROUTER & PROCEDURE (THE IMPORTANT BIT)
 *
 * These are the pieces you use to build your tRPC API. You should import these a lot in the
 * "/src/server/api/routers" directory.
 */

/**
 * This is how you create new routers and sub-routers in your tRPC API.
 *
 * @see https://trpc.io/docs/router
 */
export const createTRPCRouter = t.router;

const auditedProcedure = t.procedure.use(
	async ({ ctx, path, type, getRawInput, next }) => {
		if (!isAuditStreamEnabled()) return next();
		const auditRequestId = nanoid();
		const startedAt = Date.now();
		const result = await next({ ctx: { auditRequestId } });
		const errorCode = result.ok ? undefined : result.error.code;
		if (shouldAuditProcedure(path, type, errorCode)) {
			// The procedure already ran; a logging failure must not turn it into a 500.
			try {
				const input = await getRawInput().catch(() => undefined);
				emitAuditEvent({
					source: "trpc",
					path,
					type,
					ok: result.ok,
					errorCode,
					durationMs: Date.now() - startedAt,
					requestId: auditRequestId,
					input: redactAuditValue(input),
					...requestAuditFields(ctx.req, ctx.session, ctx.user),
				});
			} catch (error) {
				console.error("[audit-stream] Failed to audit procedure:", error);
			}
		}
		return result;
	},
);

const ROUTERS_WITHOUT_PLAN = ["stripe.", "cloudServer.", "sensitiveAction."];

const PATHS_WITHOUT_PLAN = new Set([
	"user.get",
	"user.session",
	"user.getPermissions",
	"user.getScopedPermissions",
	"user.haveRootAccess",
	"user.hasPassword",
	"user.getInvitations",
	"user.update",
	"user.listSessions",
	"user.revokeSession",
	"user.listPasskeys",
	"user.requestAccountDeletionCode",
	"user.deleteAccount",
	"organization.all",
	"organization.one",
	"organization.active",
	"organization.setDefault",
	"whitelabeling.get",
	"whitelabeling.getPublic",
	"settings.isCloud",
	"settings.getDokployVersion",
	"settings.getPostHogConfig",
	"licenseKey.haveValidLicenseKey",
	"project.onboardingStatus",
	"project.saveOnboardingStep",
	"project.completeOnboarding",
	"server.count",
	"server.withSSHKey",
]);

const planProcedure = auditedProcedure.use(async ({ ctx, path, next }) => {
	if (
		!IS_CLOUD ||
		!ctx.user?.ownerId ||
		!ctx.session?.activeOrganizationId ||
		PATHS_WITHOUT_PLAN.has(path) ||
		ROUTERS_WITHOUT_PLAN.some((router) => path.startsWith(router))
	) {
		return next();
	}
	if (
		!(await hasPlanAccess(ctx.user.ownerId, ctx.session.activeOrganizationId))
	) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: "Subscribe to a plan in Settings → Billing to use Dokploy",
		});
	}
	return next();
});

// One lookup per request: a page's batch runs many procedures for one session.
const twoFactorChecks = new WeakMap<object, Promise<boolean>>();

/**
 * With "Require two-factor authentication" on, a member who has neither TOTP
 * nor a passkey can only reach the setup page. Existing sessions are not
 * signed out; their next call is refused and the dashboard redirects.
 */
const twoFactorGate = t.middleware(async ({ ctx, path, next }) => {
	if (!ctx.user || !ctx.session) return next();
	const key = ctx.session as object;
	let pending = twoFactorChecks.get(key);
	if (!pending) {
		pending = needsTwoFactorSetup({
			user: ctx.user,
			session: ctx.session as { activeOrganizationId?: string | null },
			apiKey: !!ctx.req?.headers?.["x-api-key"],
		});
		twoFactorChecks.set(key, pending);
	}
	if (!twoFactorGateAllows(path, await pending)) {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: TWO_FACTOR_SETUP_MESSAGE,
		});
	}
	return next();
});

/**
 * The DevOps areas (shells, network rules, the platform itself, access and
 * secrets) need the owner, a DevOps mark or an approved grant on top of the
 * role, and never pass for an API key or agent.
 */
const abhashDevopsGuard = t.middleware(async ({ ctx, path, type, next }) => {
	if (!ctx.session || !ctx.user) return next();
	const area = devopsAreaOf(path, type);
	if (!area) return next();
	await assertDevops(
		{
			userId: ctx.user.id,
			organizationId: ctx.session.activeOrganizationId,
			sessionId: (ctx.session as { id?: string }).id,
			viaKey: !!ctx.actor?.keyId || !!ctx.req?.headers?.["x-api-key"],
		},
		area,
	);
	return next();
});

const gatedProcedure = planProcedure.use(twoFactorGate).use(abhashDevopsGuard);

/**
 * Public (unauthenticated) procedure
 *
 * This is the base piece you use to build new queries and mutations on your tRPC API. It does not
 * guarantee that a user querying is authorized, but you can still access user session data if they
 * are logged in.
 */
export const publicProcedure = auditedProcedure;

/**
 * Identifies the caller for rate limiting: the user when signed in (so one
 * account can't multiply its budget across IPs), otherwise the client address.
 */
const rateLimitKey = (ctx: {
	user?: { id?: string } | null;
	req?: {
		headers?: Record<string, unknown>;
		socket?: { remoteAddress?: string };
	};
}) => {
	if (ctx.user?.id) return `user:${ctx.user.id}`;
	const forwarded = ctx.req?.headers?.["x-forwarded-for"];
	const realIp = ctx.req?.headers?.["x-real-ip"];
	const ip =
		(typeof forwarded === "string" ? forwarded.split(",")[0]?.trim() : null) ||
		(typeof realIp === "string" ? realIp : null) ||
		ctx.req?.socket?.remoteAddress ||
		"unknown";
	return `ip:${ip}`;
};

/**
 * Applies a per-caller ceiling. Queries are left alone — a dashboard page
 * fires dozens and throttling them would break the UI — but every mutation
 * goes through here, which is the surface that changes state.
 */
export const withRateLimit = (limit: number, windowSeconds: number) =>
	t.middleware(({ ctx, path, type, next }) => {
		if (type !== "mutation") return next();
		const result = consume(
			`${rateLimitKey(ctx)}:${path}`,
			limit,
			windowSeconds,
		);
		if (!result.allowed) throw rateLimitError(result.retryAfterSeconds);
		return next();
	});

/** Default mutation ceiling: generous for humans, a wall for scripts. */
const defaultMutationRateLimit = withRateLimit(60, 60);

/**
 * API keys and agents: a key's own limits are applied, and credentials are
 * masked out of whatever the procedure returns. People are unaffected.
 */
const abhashActorGuard = t.middleware(async ({ ctx, path, type, next }) => {
	const forwarded = ctx.req?.headers?.["x-forwarded-for"];
	if (!ctx.actor) return next();
	const denial = await checkKeyPolicy(
		ctx.actor,
		path,
		type,
		(typeof forwarded === "string" ? forwarded.split(",")[0]?.trim() : null) ||
			ctx.req?.socket?.remoteAddress ||
			undefined,
	);
	if (denial) throw new TRPCError(denial);
	const result = await next();
	return result.ok
		? { ...result, data: redactForActor(result.data, ctx.actor) }
		: result;
});

/**
 * Scoped access checks flip `abhashRedact.secrets` when the caller passed but
 * may not reveal variables at that target (a Viewer or Deployer grant). The
 * holder is an object so the flag survives tRPC copying ctx between layers.
 * Otherwise variable values are still masked for everyone: only the audited
 * reveal call sets `revealed` and sends them.
 */
const abhashSecretGuard = t.middleware(async ({ type, next }) => {
	if (type === "subscription") return next();
	const abhashRedact = { secrets: false, revealed: false };
	const result = await next({ ctx: { abhashRedact } });
	if (!result.ok) return result;
	if (abhashRedact.secrets) {
		return { ...result, data: redactSecrets(result.data) };
	}
	return abhashRedact.revealed
		? result
		: { ...result, data: maskEnvInRows(result.data) };
});

/**
 * Protected (authenticated) procedure
 *
 * If you want a query or mutation to ONLY be accessible to logged in users, use this. It verifies
 * the session is valid and guarantees `ctx.session.user` is not null.
 *
 * @see https://trpc.io/docs/procedures
 */
export const protectedProcedure = gatedProcedure
	.use(defaultMutationRateLimit)
	.use(abhashActorGuard)
	.use(({ ctx, next }) => {
		if (!ctx.session || !ctx.user) {
			throw new TRPCError({ code: "UNAUTHORIZED" });
		}
		return next({
			ctx: {
				// infers the `session` as non-nullable
				session: ctx.session,
				user: ctx.user,
				// session: { ...ctx.session, user: ctx.user },
			},
		});
	})
	.use(abhashSecretGuard);

export const cliProcedure = gatedProcedure
	.use(defaultMutationRateLimit)
	.use(abhashActorGuard)
	.use(({ ctx, next }) => {
		if (
			!ctx.session ||
			!ctx.user ||
			(ctx.user.role !== "owner" && ctx.user.role !== "admin")
		) {
			throw new TRPCError({ code: "UNAUTHORIZED" });
		}
		return next({
			ctx: {
				// infers the `session` as non-nullable
				session: ctx.session,
				user: ctx.user,
				// session: { ...ctx.session, user: ctx.user },
			},
		});
	});

export const adminProcedure = gatedProcedure
	.use(defaultMutationRateLimit)
	.use(abhashActorGuard)
	.use(({ ctx, next }) => {
		if (
			!ctx.session ||
			!ctx.user ||
			(ctx.user.role !== "owner" && ctx.user.role !== "admin")
		) {
			throw new TRPCError({ code: "UNAUTHORIZED" });
		}
		return next({
			ctx: {
				// infers the `session` as non-nullable
				session: ctx.session,
				user: ctx.user,
				// session: { ...ctx.session, user: ctx.user },
			},
		});
	});

export const ownerProcedure = adminProcedure.use(({ ctx, next }) => {
	if (ctx.user.role !== "owner") {
		throw new TRPCError({ code: "UNAUTHORIZED" });
	}
	return next();
});

/**
 * Requires admin/owner role AND enterprise enabled with a license key in DB.
 * Does NOT call the license server on every request; full validation (haveValidLicenseKey)
 * is used in the UI gate and when activating/validating keys.
 */
export const enterpriseProcedure = gatedProcedure
	.use(defaultMutationRateLimit)
	.use(async ({ ctx, next }) => {
		if (
			!ctx.session ||
			!ctx.user ||
			(ctx.user.role !== "owner" && ctx.user.role !== "admin")
		) {
			throw new TRPCError({ code: "UNAUTHORIZED" });
		}

		const hasValidLicenseResult = await isEntitled(
			ctx.session.activeOrganizationId,
		);

		if (!hasValidLicenseResult) {
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "Valid enterprise license required",
			});
		}

		return next({
			ctx: {
				session: ctx.session,
				user: ctx.user,
			},
		});
	});

export const selfHostedProcedure = protectedProcedure.use(({ next }) => {
	if (IS_CLOUD) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "This is not available on Dokploy Cloud",
		});
	}
	return next();
});

export const instanceOwnerProcedure = selfHostedProcedure.use(
	async ({ ctx, next }) => {
		if (!(await isInstanceOwner(ctx.user.id))) {
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "Only the instance owner can do this",
			});
		}
		return next();
	},
);

export const requireSensitiveVerification = t.middleware(
	async ({ ctx, next }) => {
		const allowed = await isSensitiveActionAllowed({
			sessionId: ctx.session?.id,
			isApiKeyRequest: !!ctx.req?.headers?.["x-api-key"],
		});
		if (!allowed) {
			throw new TRPCError({
				code: "FORBIDDEN",
				message: SENSITIVE_VERIFICATION_REQUIRED,
			});
		}
		return next();
	},
);

/**
 * Permission-checked procedure factory.
 *
 * Verifies the caller has the required resource+action permission before the
 * handler runs. Works for all role types:
 * - owner / admin  → always granted (static roles, no license needed)
 * - member         → legacy boolean fields (no license needed)
 * - custom role    → enterprise license verified automatically inside resolveRole
 *
 * Usage:
 *   create: withPermission("project", "create")
 *     .input(...)
 *     .mutation(async ({ ctx, input }) => { ... })
 */
export const withPermission = <R extends Resource>(
	resource: R,
	action: ActionOf<R>,
) =>
	protectedProcedure.use(async ({ ctx, next }) => {
		await checkPermission(ctx, { [resource]: [action] } as any);
		// Carried to the scoped checks (checkServiceAccess and friends), which
		// then require the route's permission on the specific target rather
		// than anywhere in the organization.
		const required = (ctx as { abhashRequired?: Record<string, string[]> })
			.abhashRequired;
		return next({
			ctx: {
				abhashRequired: {
					...required,
					[resource]: [...(required?.[resource] ?? []), action],
				},
			},
		});
	});

export const withAnyPermission = <R extends Resource>(
	resource: R,
	actions: ActionOf<R>[],
) =>
	protectedProcedure.use(async ({ ctx, next }) => {
		const permissions = await resolvePermissions(ctx);
		const resourcePerms = permissions[resource];

		if (resourcePerms) {
			for (const action of actions) {
				if ((resourcePerms as Record<string, boolean>)[action as string]) {
					return next();
				}
			}
		}

		throw new TRPCError({
			code: "UNAUTHORIZED",
			message: "Permission denied",
		});
	});
