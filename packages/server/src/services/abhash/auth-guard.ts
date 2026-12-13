import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { and, eq } from "drizzle-orm";
import { IS_CLOUD } from "../../constants";
import { db } from "../../db";
import { account, member, passkey, user } from "../../db/schema";
import { requestNetworkFields } from "../../lib/audit-stream";
import { getWebServerSettings } from "../web-server-settings";
import { createAuditLog } from "./audit-log";
import { getSetting, isFlagEnabled } from "./flags";
import { scimUsersAfter, scimUsersBefore } from "./scim/users-hooks";

export type LoginMethod = "emailPassword" | "github" | "google" | "passkey";
export type AuthMethodsConfig = Record<LoginMethod, boolean>;

export const ALL_METHODS_ENABLED: AuthMethodsConfig = {
	emailPassword: true,
	github: true,
	google: true,
	passkey: true,
};

// The SSO and SCIM plugins stay registered so their tables and server-side
// APIs exist, but their management endpoints must never be reachable over
// HTTP: /sso/register only needs a session, and a provider registered for the
// owner's email domain could be used to take over the owner's account. Fork
// routers call these through auth.api.* (no request), which is allowed.
const HTTP_BLOCKED_PREFIXES = [
	"/sso/",
	"/scim/generate-token",
	"/scim/list-provider-connections",
	"/scim/get-provider-connection",
	"/scim/delete-provider-connection",
	"/organization/create-role",
	"/organization/update-role",
	"/organization/delete-role",
	"/organization/update-member-role",
	// Bypasses the account deletion flow (audit, invitations, billing).
	"/admin/remove-user",
];

const SOCIAL_METHODS = new Set<LoginMethod>(["github", "google"]);

const asSocialMethod = (provider: unknown): LoginMethod | null =>
	typeof provider === "string" && SOCIAL_METHODS.has(provider as LoginMethod)
		? (provider as LoginMethod)
		: null;

/** The login method an auth endpoint belongs to, or null if it is not gated. */
export const loginMethodForPath = (
	path: string,
	body: unknown,
): LoginMethod | null => {
	if (
		path === "/sign-in/email" ||
		path === "/sign-up/email" ||
		path === "/request-password-reset" ||
		path === "/forget-password" ||
		path.startsWith("/reset-password")
	) {
		return "emailPassword";
	}
	if (path === "/sign-in/social" || path === "/link-social") {
		return asSocialMethod((body as { provider?: unknown } | null)?.provider);
	}
	if (path.startsWith("/callback/")) {
		return asSocialMethod(path.slice("/callback/".length));
	}
	if (
		path === "/passkey/generate-authenticate-options" ||
		path === "/passkey/verify-authentication"
	) {
		return "passkey";
	}
	return null;
};

// OIDC sign-in and its callback: reachable only while SSO is switched on.
// SAML is not offered, so its endpoints stay blocked with the rest of /sso/.
export const isSsoSignInPath = (path: string) =>
	path === "/sign-in/sso" || path.startsWith("/sso/callback/");

export const isHttpBlockedPath = (path: string) =>
	!isSsoSignInPath(path) &&
	HTTP_BLOCKED_PREFIXES.some((prefix) => path.startsWith(prefix));

export type EnforceSso = { enabled: boolean; allowPasskey: boolean };
export const ENFORCE_SSO_OFF: EnforceSso = {
	enabled: false,
	allowPasskey: true,
};

const isOrgOwnerEmail = async (email: unknown) => {
	if (typeof email !== "string" || !email) return false;
	const row = await db
		.select({ role: member.role })
		.from(member)
		.innerJoin(user, eq(user.id, member.userId))
		.where(
			and(eq(user.email, email.toLowerCase().trim()), eq(member.role, "owner")),
		)
		.limit(1);
	return row.length > 0;
};

/**
 * With SSO enforced, only an organization owner may still use a password
 * (sign-in and reset), as a break-glass path should the identity provider be
 * unavailable. Social sign-in is off; passkeys follow the setting.
 */
const assertAllowedUnderEnforcement = async (
	method: LoginMethod,
	path: string,
	body: unknown,
) => {
	const enforce = await getSetting<EnforceSso>("sso.enforce", ENFORCE_SSO_OFF);
	if (!enforce.enabled) return;
	if (method === "passkey" && enforce.allowPasskey) return;
	const email = (body as { email?: unknown } | null)?.email;
	const breakGlass =
		method === "emailPassword" &&
		(path === "/sign-in/email" ||
			path === "/request-password-reset" ||
			path === "/forget-password") &&
		(await isOrgOwnerEmail(email));
	if (breakGlass) {
		await createAuditLog({
			userEmail: String(email),
			userRole: "owner",
			action: "login",
			resourceType: "security",
			resourceName: "break-glass",
			metadata: {
				path,
				note: "Owner password sign-in attempted while SSO is enforced",
			},
		});
		return;
	}
	throw new APIError("FORBIDDEN", {
		message:
			"Single sign-on is required. Use your organization's SSO provider.",
	});
};

const CACHE_TTL_MS = 10_000;
// Shared across route bundles; see the note in ./flags.ts.
const shared = globalThis as unknown as {
	__abhashAuthMethods?: { value: AuthMethodsConfig; expiresAt: number } | null;
};

export const invalidateAuthMethodsCache = () => {
	shared.__abhashAuthMethods = null;
};

export const getEffectiveAuthMethods = async (): Promise<AuthMethodsConfig> => {
	if (IS_CLOUD) return ALL_METHODS_ENABLED;
	const cached = shared.__abhashAuthMethods;
	if (cached && cached.expiresAt > Date.now()) return cached.value;
	const settings = await getWebServerSettings();
	const value = {
		...ALL_METHODS_ENABLED,
		...(settings?.authMethodsConfig ?? {}),
	};
	shared.__abhashAuthMethods = { value, expiresAt: Date.now() + CACHE_TTL_MS };
	return value;
};

export const abhashAuthBefore = createAuthMiddleware(async (ctx) => {
	const path = ctx.path ?? "";
	if (ctx.request && isHttpBlockedPath(path)) {
		throw new APIError("NOT_FOUND");
	}
	if (
		ctx.request &&
		isSsoSignInPath(path) &&
		!(await isFlagEnabled("sso.enabled"))
	) {
		throw new APIError("NOT_FOUND");
	}

	if (ctx.request && path.startsWith("/scim/v2/")) {
		const response = await scimUsersBefore(ctx);
		if (response) return response;
	}

	const method = loginMethodForPath(path, ctx.body);
	if (!method) return;
	const methods = await getEffectiveAuthMethods();
	if (!methods[method]) {
		throw new APIError("FORBIDDEN", {
			message: "This sign-in method is disabled",
		});
	}
	await assertAllowedUnderEnforcement(method, path, ctx.body);
});

const socialConfigured: Record<"github" | "google", () => boolean> = {
	github: () =>
		!!process.env.GITHUB_CLIENT_ID && !!process.env.GITHUB_CLIENT_SECRET,
	google: () =>
		!!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET,
};

/**
 * Login methods the given user could actually sign in with under `config`.
 * Used to refuse a change that would lock its author out, now that disabled
 * methods are rejected by the server instead of merely hidden.
 */
export const usableMethodsFor = async (
	userId: string,
	config: AuthMethodsConfig,
): Promise<LoginMethod[]> => {
	const [accounts, passkeys] = await Promise.all([
		db.query.account.findMany({
			where: eq(account.userId, userId),
			columns: { providerId: true },
		}),
		db.query.passkey.findMany({
			where: eq(passkey.userId, userId),
			columns: { id: true },
		}),
	]);
	const providers = new Set(accounts.map((a) => a.providerId));
	const usable: LoginMethod[] = [];
	if (config.emailPassword && providers.has("credential")) {
		usable.push("emailPassword");
	}
	for (const social of ["github", "google"] as const) {
		if (config[social] && socialConfigured[social]() && providers.has(social)) {
			usable.push(social);
		}
	}
	if (config.passkey && passkeys.length > 0) usable.push("passkey");
	return usable;
};

const FAILED_SIGN_IN_PATHS = [
	"/sign-in/email",
	"/two-factor/verify-totp",
	"/two-factor/verify-backup-code",
	"/two-factor/verify-otp",
];

/** Security alerts that hang off auth endpoints; they never hold up the response. */
const alertOnAuthOutcome = (ctx: {
	path?: string;
	body?: unknown;
	request?: Request;
	context: {
		returned?: unknown;
		session?: { user: { id: string; email: string } } | null;
	};
}) => {
	const path = ctx.path ?? "";
	const returned = ctx.context.returned;
	const failed =
		isAPIError(returned) && [401, 403].includes(returned.statusCode);
	const ip = ctx.request ? requestNetworkFields(ctx.request.headers).ip : null;
	if (failed && FAILED_SIGN_IN_PATHS.includes(path)) {
		const email = (ctx.body as { email?: unknown } | undefined)?.email;
		void import("./notifications/failed-logins")
			.then(({ recordFailedSignIn }) =>
				recordFailedSignIn({
					email: typeof email === "string" ? email : null,
					ip,
					method: path.startsWith("/two-factor") ? "2FA code" : "Password",
				}),
			)
			.catch(() => undefined);
	}
	const sessionUser = ctx.context.session?.user;
	if (!isAPIError(returned) && path === "/two-factor/disable" && sessionUser) {
		void import("./notifications/security-events")
			.then(({ notifyTwoFactorDisabled }) =>
				notifyTwoFactorDisabled(sessionUser, ip),
			)
			.catch(() => undefined);
	}
};

export const abhashAuthAfter = createAuthMiddleware(async (ctx) => {
	if (ctx.request && ctx.path?.startsWith("/scim/v2/"))
		await scimUsersAfter(ctx);
	if (ctx.request) alertOnAuthOutcome(ctx);
});
