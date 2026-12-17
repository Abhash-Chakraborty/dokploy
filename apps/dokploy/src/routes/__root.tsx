import "~/lib/patch-dom-for-translation";
import {
	createRootRouteWithContext,
	HeadContent,
	Outlet,
	Scripts,
} from "@tanstack/react-router";
import { ThemeProvider } from "next-themes";
import type { ReactNode } from "react";
import { DevopsAskDialog } from "~/components/abhash/devops/devops-request";
import { SearchCommand } from "~/components/dashboard/search-command";
import { Analytics } from "~/components/shared/analytics";
import { ErrorPage } from "~/components/shared/error-page";
import { SensitiveActionDialog } from "~/components/shared/sensitive-action-dialog";
import { Toaster } from "~/components/ui/sonner";
import { TooltipProvider } from "~/components/ui/tooltip";
import { fetchDocumentProps } from "~/lib/api-fetch";
import type { DocumentProps } from "~/lib/endpoints";
import {
	installStaleChunkReload,
	isStaleChunkError,
	reloadForStaleChunk,
} from "~/lib/stale-chunk";
import type { RouterContext } from "~/router";
import appCss from "../styles.css?url";

installStaleChunkReload();

const DEFAULT_DESCRIPTION =
	"The Open Source alternative to Netlify, Vercel, Heroku.";

const Providers = ({ children }: { children: ReactNode }) => {
	return (
		<TooltipProvider>
			<ThemeProvider
				attribute="class"
				defaultTheme="system"
				enableSystem
				disableTransitionOnChange
			>
				<Analytics />
				<Toaster richColors />
				<SearchCommand />
				<SensitiveActionDialog />
				<DevopsAskDialog />
				{children}
			</ThemeProvider>
		</TooltipProvider>
	);
};

const RootDocument = ({ children }: { children: ReactNode }) => (
	<html lang="en" className="font-sans" suppressHydrationWarning>
		<head>
			<HeadContent />
		</head>
		<body className="flex h-full w-full flex-col font-sans">
			<Providers>{children}</Providers>
			<Scripts />
		</body>
	</html>
);

const documentHead = (props: DocumentProps | undefined) => {
	const title = props?.appName || "Dokploy";
	const description = props?.appDescription || DEFAULT_DESCRIPTION;
	let ogImage = props?.ogImageUrl || "/og.png";
	if (ogImage.startsWith("/") && props?.baseUrl) {
		ogImage = `${props.baseUrl}${ogImage}`;
	}
	const favicon = props?.faviconHref || "/icon.svg";

	return {
		meta: [
			{ charSet: "utf-8" },
			{ name: "viewport", content: "width=device-width, initial-scale=1" },
			{ title },
			{ property: "og:title", content: title },
			{ property: "og:description", content: description },
			{ property: "og:image", content: ogImage },
		],
		links: [
			{ rel: "stylesheet", href: appCss },
			...(props?.faviconLightHref
				? [
						{
							rel: "icon",
							href: favicon,
							media: "(prefers-color-scheme: dark)",
						},
						{
							rel: "icon",
							href: props.faviconLightHref,
							media: "(prefers-color-scheme: light)",
						},
					]
				: [{ rel: "icon", href: favicon }]),
		],
		styles: props?.customCss
			? [{ id: "whitelabeling-styles", children: props.customCss }]
			: [],
	};
};

export const Route = createRootRouteWithContext<RouterContext>()({
	validateSearch: (
		search: Record<string, unknown>,
	): { signup?: string; subscription?: string; tier?: string } => ({
		signup: typeof search.signup === "string" ? search.signup : undefined,
		subscription:
			typeof search.subscription === "string" ? search.subscription : undefined,
		tier: search.tier === undefined ? undefined : String(search.tier),
	}),
	loader: async ({ context }) => {
		// Loaded with the document so the login, error and 404 pages render
		// branded on the server instead of switching after hydration.
		const [props] = await Promise.all([
			fetchDocumentProps().catch(() => undefined),
			context.trpc.whitelabeling.getPublic.ensureData().catch(() => null),
		]);
		return props;
	},
	// Like _document.getInitialProps: computed on the initial document request only.
	shouldReload: false,
	head: ({ loaderData }) => documentHead(loaderData),
	shellComponent: RootDocument,
	component: Outlet,
	notFoundComponent: () => <ErrorPage statusCode={404} />,
	errorComponent: ({ error }) => {
		if (isStaleChunkError(error)) reloadForStaleChunk();
		return <ErrorPage statusCode={500} />;
	},
});
