import { IS_CLOUD } from "../../constants";
import { getWebServerSettings } from "../web-server-settings";

/**
 * Branding for pages rendered without a session (login, error pages and the
 * SSR document shell). This fork enables whitelabeling without a license, so
 * unlike upstream's variant it does not check one.
 */
export const getAbhashPublicWhitelabelingConfig = async () => {
	if (IS_CLOUD) return null;

	const config = (await getWebServerSettings())?.whitelabelingConfig;
	if (!config) return null;

	const {
		appName,
		appDescription,
		logoUrl,
		loginLogoUrl,
		faviconUrl,
		customCss,
		ogImageUrl,
		errorPageTitle,
		errorPageDescription,
		footerText,
		loginHeading,
		loginSubheading,
		loginLinkLabel,
		loginLinkUrl,
		hideCommunityLinks,
		hideLoginGradient,
	} = config;
	return {
		appName,
		appDescription,
		logoUrl,
		loginLogoUrl,
		faviconUrl,
		customCss,
		ogImageUrl,
		errorPageTitle,
		errorPageDescription,
		footerText,
		loginHeading: loginHeading ?? null,
		loginSubheading: loginSubheading ?? null,
		loginLinkLabel: loginLinkLabel ?? null,
		loginLinkUrl: loginLinkUrl ?? null,
		hideCommunityLinks: hideCommunityLinks ?? false,
		hideLoginGradient: hideLoginGradient ?? false,
		passwordResetGuide: config.passwordResetGuide ?? null,
		supportEmail: config.supportEmail ?? null,
		dualModeBranding: config.dualModeBranding ?? false,
		logoLightUrl: config.dualModeBranding
			? (config.logoLightUrl ?? null)
			: null,
		loginLogoLightUrl: config.dualModeBranding
			? (config.loginLogoLightUrl ?? null)
			: null,
		faviconLightUrl: config.dualModeBranding
			? (config.faviconLightUrl ?? null)
			: null,
	};
};
