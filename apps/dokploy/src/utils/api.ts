import {
	createWSClient,
	httpBatchLink,
	httpLink,
	splitLink,
	TRPCClientError,
	type TRPCLink,
	wsLink,
} from "@trpc/client";
import { createTRPCReact } from "@trpc/react-query";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import { observable } from "@trpc/server/observable";
import superjson from "superjson";
import type { AppRouter } from "@/server/api/root";
import {
	isSensitiveVerificationError,
	requestSensitiveVerification,
	VERIFICATION_CANCELLED_MESSAGE,
} from "~/lib/sensitive-action";

// A read that stalls on the network (seen behind Cloudflare over HTTP/3) would otherwise leave a page
// pending forever with nothing drawn. Reads give up and are retried by React Query; mutations such as
// deploys and cleanups may legitimately run long, so they keep the browser's own timeout.
const QUERY_TIMEOUT_MS = 20_000;

export const fetchWithReadTimeout: typeof fetch = (input, init) => {
	if ((init?.method ?? "GET").toUpperCase() !== "GET")
		return fetch(input, init);
	const timeout = AbortSignal.timeout(QUERY_TIMEOUT_MS);
	const signal = init?.signal
		? AbortSignal.any([init.signal, timeout])
		: timeout;
	return fetch(input, { ...init, signal });
};

// Smaller batches: one failed request then costs a few queries instead of every query on the page.
const BATCH_LIMITS = { maxURLLength: 2000, maxItems: 10 } as const;

const getBaseUrl = () => {
	if (typeof window !== "undefined") return "";
	return `http://localhost:${process.env.PORT ?? 3000}`;
};

const getWsUrl = () => {
	if (typeof window === "undefined") return null;

	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	const host = window.location.host;

	return `${protocol}${host}/drawer-logs`;
};

let wsClientSingleton: ReturnType<typeof createWSClient> | null = null;

const getOrCreateWSClient = () => {
	if (typeof window === "undefined") return null;

	if (!wsClientSingleton) {
		wsClientSingleton = createWSClient({
			url: getWsUrl()!,
			lazy: { enabled: true, closeMs: 3000 },
			retryDelayMs: () => 3000,
		});
	}

	return wsClientSingleton;
};

const wsClient = getOrCreateWSClient();

// Custom link because retryLink's callback is sync and can't wait for the verification dialog.
const sensitiveActionLink: TRPCLink<AppRouter> =
	() =>
	({ next, op }) =>
		observable((observer) => {
			let closed = false;
			let subscription = next(op).subscribe({
				next: (value) => observer.next(value),
				complete: () => observer.complete(),
				error: async (error) => {
					if (
						op.type === "subscription" ||
						!isSensitiveVerificationError(error)
					) {
						observer.error(error);
						return;
					}
					const verified = await requestSensitiveVerification();
					if (closed) return;
					if (!verified) {
						observer.error(
							TRPCClientError.from(new Error(VERIFICATION_CANCELLED_MESSAGE)),
						);
						return;
					}
					subscription = next(op).subscribe(observer);
				},
			});
			return () => {
				closed = true;
				subscription.unsubscribe();
			};
		});

export const links =
	typeof window !== "undefined"
		? [
				sensitiveActionLink,
				splitLink({
					condition: (op) => op.type === "subscription",
					true: wsLink({
						client: wsClient!,
						transformer: superjson,
					}),
					false: splitLink({
						condition: (op) =>
							op.input instanceof FormData || op.context.skipBatch === true,
						true: httpLink({
							url: `${getBaseUrl()}/api/trpc`,
							transformer: superjson,
							fetch: fetchWithReadTimeout,
						}),
						false: httpBatchLink({
							url: `${getBaseUrl()}/api/trpc`,
							transformer: superjson,
							fetch: fetchWithReadTimeout,
							...BATCH_LIMITS,
						}),
					}),
				}),
			]
		: [
				httpBatchLink({
					url: `${getBaseUrl()}/api/trpc`,
					transformer: superjson,
					...BATCH_LIMITS,
				}),
			];

export const api = createTRPCReact<AppRouter>();

export type RouterInputs = inferRouterInputs<AppRouter>;
export type RouterOutputs = inferRouterOutputs<AppRouter>;
