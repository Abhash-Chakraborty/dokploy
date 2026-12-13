import { eq } from "drizzle-orm";
import { db } from "../../db";
import { passkey, user } from "../../db/schema";
import { getSetting, setSetting } from "./flags";

/**
 * Sent with FORBIDDEN while a member still has to set up a second factor.
 * The dashboard matches on it to send them to the setup page, so keep it in
 * step with TWO_FACTOR_SETUP_MESSAGE in apps/dokploy/src/lib/two-factor.ts.
 */
export const TWO_FACTOR_SETUP_MESSAGE =
	"This organization requires two-factor authentication. Set up an authenticator app or a passkey at /two-factor-setup to continue.";

export const TWO_FACTOR_SETUP_PAGE = "/two-factor-setup";

/**
 * What the setup page needs while everything else is closed. Setting up TOTP
 * and passkeys, and signing out, go through Better Auth, not tRPC.
 */
export const TWO_FACTOR_SETUP_PATHS = new Set([
	"user.get",
	"user.session",
	"user.hasPassword",
	"user.listPasskeys",
	"access.twoFactor.status",
	// Setting up TOTP can ask the member to confirm their password first.
	"sensitiveAction.methods",
	"sensitiveAction.verifyPassword",
	"settings.isCloud",
	"whitelabeling.getPublic",
]);

const requiredKey = (organizationId: string) =>
	`auth.require2fa:${organizationId}`;

export const isTwoFactorRequired = async (
	organizationId: string | null | undefined,
) =>
	organizationId
		? (await getSetting<boolean>(requiredKey(organizationId), false)) === true
		: false;

export const setTwoFactorRequired = (
	organizationId: string,
	required: boolean,
	updatedBy: string,
) => setSetting(requiredKey(organizationId), required, updatedBy);

// Agents are members with a generated, undeliverable address.
export const isAgentEmail = (email: string | null | undefined) =>
	!!email && email.toLowerCase().endsWith("@agents.invalid");

export type SecondFactors = { totp: boolean; passkey: boolean };

export const secondFactorsOf = async (
	userId: string,
): Promise<SecondFactors> => {
	const [row, key] = await Promise.all([
		db.query.user.findFirst({
			where: eq(user.id, userId),
			columns: { twoFactorEnabled: true },
		}),
		db.query.passkey.findFirst({
			where: eq(passkey.userId, userId),
			columns: { id: true },
		}),
	]);
	// Better Auth sets twoFactorEnabled only once the first TOTP code verifies.
	return { totp: !!row?.twoFactorEnabled, passkey: !!key };
};

export const hasSecondFactor = (factors: SecondFactors) =>
	factors.totp || factors.passkey;

export type GateCaller = {
	user: { id: string; email?: string | null } | null | undefined;
	session:
		| { activeOrganizationId?: string | null; apiKeyId?: string | null }
		| null
		| undefined;
	/** Set when the request authenticated with x-api-key. */
	apiKey?: boolean;
};

/**
 * API keys act without a browser session, so 2FA does not apply. Agents only
 * ever act through API keys, so they are covered here. The email address is
 * deliberately not trusted: a person could change theirs to look like an agent.
 */
export const isTwoFactorExempt = (caller: GateCaller) =>
	!!caller.apiKey || !!caller.session?.apiKeyId;

/**
 * True when this caller must set up a second factor before doing anything
 * else in their active organization.
 */
export const needsTwoFactorSetup = async (
	caller: GateCaller,
): Promise<boolean> => {
	if (!caller.user?.id || isTwoFactorExempt(caller)) return false;
	if (!(await isTwoFactorRequired(caller.session?.activeOrganizationId))) {
		return false;
	}
	return !hasSecondFactor(await secondFactorsOf(caller.user.id));
};

/** Whether a tRPC call at `path` goes through for a caller in this state. */
export const twoFactorGateAllows = (path: string, needsSetup: boolean) =>
	!needsSetup || TWO_FACTOR_SETUP_PATHS.has(path);
