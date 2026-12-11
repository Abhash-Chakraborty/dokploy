import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import {
	httpBatchLink,
	TRPCClientError,
	unstable_localLink,
} from "@trpc/client";
import { createTRPCQueryUtils } from "@trpc/react-query";
import superjson from "superjson";
import type { AppRouter } from "@/server/api/root";
import { RoutePending } from "~/components/shared/route-pending";
import { apiFetch } from "~/lib/api-fetch";
import { api, links } from "~/utils/api";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: {
				// Without it, what a loader just fetched is refetched as soon as the
				// component mounts. Each page also asks for the user, permissions and
				// settings from a dozen components, so a short staleTime refetched all
				// of them on every window focus. Live views poll on their own.
				staleTime: 15_000,
				// Network failures and read timeouts carry no HTTP status; they get a few
				// more tries, while real server errors still fail after one retry.
				retry: (failureCount, error) =>
					failureCount <
					(error instanceof TRPCClientError && !error.data?.httpStatus ? 3 : 1),
			},
		},
	});
	const ssrApi = import.meta.env.SSR ? globalThis.__DOKPLOY_SSR_API : undefined;
	const trpcClient = api.createClient(
		import.meta.env.SSR
			? {
					links: [
						ssrApi
							? unstable_localLink({
									router: ssrApi.router,
									createContext: ssrApi.createContext,
									transformer: superjson,
								})
							: httpBatchLink({
									url: "/api/trpc",
									transformer: superjson,
									fetch: (url, init) =>
										apiFetch(String(url), init as RequestInit),
								}),
					],
				}
			: { links },
	);
	const trpc = createTRPCQueryUtils({ queryClient, client: trpcClient });

	const router = createRouter({
		routeTree,
		context: { queryClient, trpc },
		scrollRestoration: true,
		defaultPreload: "intent",
		defaultPendingComponent: RoutePending,
		defaultPendingMs: 200,
		defaultPendingMinMs: 0,
		Wrap: ({ children }) => (
			<api.Provider client={trpcClient} queryClient={queryClient}>
				{children}
			</api.Provider>
		),
	});
	setupRouterSsrQueryIntegration({ router, queryClient });

	return router;
}

export type RouterContext = {
	queryClient: QueryClient;
	trpc: ReturnType<typeof createTRPCQueryUtils<AppRouter>>;
};

declare module "@tanstack/react-router" {
	interface Register {
		router: ReturnType<typeof getRouter>;
	}
}
