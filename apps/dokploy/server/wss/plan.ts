import { needsTwoFactorSetup } from "@dokploy/server/services/abhash/two-factor-gate";
import { hasPlanAccess } from "@/server/utils/billing";

type WssUser = { ownerId: string } | null | undefined;
type WssSession = { activeOrganizationId?: string | null } | null | undefined;

export const hasPlanOverWss = async (user: WssUser, session: WssSession) => {
	if (!user?.ownerId || !session?.activeOrganizationId) return true;
	return hasPlanAccess(user.ownerId, session.activeOrganizationId);
};

type WssCaller = { id: string; email?: string | null } | null | undefined;
type WssCallerSession =
	| { activeOrganizationId?: string | null; apiKeyId?: string | null }
	| null
	| undefined;

/** Same rule as the tRPC gate: no terminals or logs before 2FA is set up. */
export const needsTwoFactorOverWss = (
	user: WssCaller,
	session: WssCallerSession,
) => needsTwoFactorSetup({ user, session });

export const isSignInBlockedOverWss = (
	session: { signInBlock?: string | null } | null | undefined,
) => !!session?.signInBlock;
