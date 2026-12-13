// Must match TWO_FACTOR_SETUP_MESSAGE in packages/server/src/services/abhash/two-factor-gate.ts.
export const TWO_FACTOR_SETUP_MESSAGE =
	"This organization requires two-factor authentication. Set up an authenticator app or a passkey at /two-factor-setup to continue.";

export const TWO_FACTOR_SETUP_PAGE = "/two-factor-setup";

export const isTwoFactorSetupError = (error: unknown) =>
	(error as { message?: string } | null)?.message === TWO_FACTOR_SETUP_MESSAGE;

let redirecting = false;

/** A full navigation, so every cached query from the dashboard is dropped. */
export const redirectToTwoFactorSetup = () => {
	if (typeof window === "undefined" || redirecting) return;
	if (window.location.pathname === TWO_FACTOR_SETUP_PAGE) return;
	redirecting = true;
	window.location.assign(TWO_FACTOR_SETUP_PAGE);
};
