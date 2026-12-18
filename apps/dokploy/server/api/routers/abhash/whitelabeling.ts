import {
	getAbhashPublicWhitelabelingConfig,
	getWebServerSettings,
	IS_CLOUD,
	updateWebServerSettings,
} from "@dokploy/server";
import { db } from "@dokploy/server/db";
import { organization } from "@dokploy/server/db/schema";
import {
	BRAND_MAX_BYTES,
	BrandAssetError,
	brandAssetUsage,
	deleteBrandAsset,
	isBrandFileName,
	listBrandAssets,
	saveBrandAsset,
} from "@dokploy/server/services/abhash/brand-assets";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { apiUpdateWhitelabeling } from "@/server/db/schema";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
	publicProcedure,
} from "../../trpc";

const emptyWhitelabelingConfig = {
	appName: null,
	appDescription: null,
	logoUrl: null,
	faviconUrl: null,
	customCss: null,
	loginLogoUrl: null,
	supportUrl: null,
	docsUrl: null,
	errorPageTitle: null,
	errorPageDescription: null,
	ogImageUrl: null,
	footerText: null,
	loginHeading: null,
	loginSubheading: null,
	loginLinkLabel: null,
	loginLinkUrl: null,
	hideCommunityLinks: null,
	hideLoginGradient: null,
	passwordResetGuide: null,
	supportEmail: null,
	logoLightUrl: null,
	loginLogoLightUrl: null,
	faviconLightUrl: null,
	dualModeBranding: false,
};

/** Invalidate the SSR branding cache so the next request picks up fresh settings. */
const clearBrandingSSRCache = () => {
	globalThis.__SETTINGS_CACHE = null;
};

const requireSelfHostedOwner = (role: string) => {
	if (IS_CLOUD) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Whitelabeling is only available on self-hosted instances",
		});
	}
	if (role !== "owner") {
		throw new TRPCError({
			code: "FORBIDDEN",
			message: "Only the owner can change brand images",
		});
	}
};

const asUserError = (error: unknown): never => {
	if (error instanceof BrandAssetError) {
		throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
	}
	throw error;
};

/** Every saved URL that may point at a brand image: white-label fields and organization logos. */
const brandedUrls = async () => {
	const config = (await getWebServerSettings())?.whitelabelingConfig;
	const urls: Record<string, string | null | undefined> = {};
	for (const [key, value] of Object.entries(config ?? {})) {
		if (typeof value === "string") urls[key] = value;
	}
	const orgs = await db
		.select({ name: organization.name, logo: organization.logo })
		.from(organization);
	for (const org of orgs) urls[`logo of organization "${org.name}"`] = org.logo;
	return urls;
};

const getConfig = async () => {
	if (IS_CLOUD) {
		return null;
	}
	const settings = await getWebServerSettings();
	return settings?.whitelabelingConfig ?? emptyWhitelabelingConfig;
};

export const abhashWhitelabelingRouter = createTRPCRouter({
	get: protectedProcedure.query(getConfig),

	update: adminProcedure
		.input(apiUpdateWhitelabeling)
		.mutation(async ({ input, ctx }) => {
			if (IS_CLOUD) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Whitelabeling is only available on self-hosted instances",
				});
			}

			if (ctx.user.role !== "owner") {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "Only the owner can update whitelabeling settings",
				});
			}

			await updateWebServerSettings({
				whitelabelingConfig: input.whitelabelingConfig,
			});

			clearBrandingSSRCache();

			return { success: true };
		}),

	reset: adminProcedure.mutation(async ({ ctx }) => {
		if (IS_CLOUD) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "Whitelabeling is only available on self-hosted instances",
			});
		}

		if (ctx.user.role !== "owner") {
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "Only the owner can reset whitelabeling settings",
			});
		}

		await updateWebServerSettings({
			whitelabelingConfig: emptyWhitelabelingConfig,
		});

		clearBrandingSSRCache();

		return { success: true };
	}),

	/** Images kept by Dokploy and served at /brand/<name>. */
	assets: adminProcedure.query(async ({ ctx }) => {
		requireSelfHostedOwner(ctx.user.role);
		return listBrandAssets();
	}),

	uploadAsset: adminProcedure
		.input(
			z.object({
				fileName: z.string().min(1).max(200),
				// base64 grows the payload by a third; allow a little slack for padding.
				dataBase64: z
					.string()
					.min(1)
					.max(Math.ceil((BRAND_MAX_BYTES * 4) / 3) + 8),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			requireSelfHostedOwner(ctx.user.role);
			const bytes = Buffer.from(input.dataBase64, "base64");
			const name = await saveBrandAsset(input.fileName, bytes).catch(
				asUserError,
			);
			clearBrandingSSRCache();
			return { name, path: `/brand/${name}` };
		}),

	deleteAsset: adminProcedure
		.input(z.object({ name: z.string().refine(isBrandFileName) }))
		.mutation(async ({ input, ctx }) => {
			requireSelfHostedOwner(ctx.user.role);
			const inUse = brandAssetUsage(input.name, await brandedUrls());
			if (inUse.length > 0) {
				throw new TRPCError({
					code: "CONFLICT",
					message: `${input.name} is still used by: ${inUse.join(", ")}. Point those at another image first.`,
				});
			}
			await deleteBrandAsset(input.name).catch(asUserError);
			return { success: true };
		}),

	// Public endpoint only for unauthenticated pages (login, register, error).
	getPublic: publicProcedure.query(() => getAbhashPublicWhitelabelingConfig()),
});
