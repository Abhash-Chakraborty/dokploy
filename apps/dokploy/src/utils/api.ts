import {
	createWSClient,
	httpBatchLink,
	httpBatchStreamLink,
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
import { askForDevopsAccess, devopsAreaOfError } from "~/lib/devops-access";
import {
	isSensitiveVerificationError,
	requestSensitiveVerification,
	VERIFICATION_CANCELLED_MESSAGE,
} from "~/lib/sensitive-action";
import {
	isSignInRequirementError,
	SIGN_IN_REQUIREMENT_PATH,
} from "~/lib/sign-in-requirement";
import {
	isTwoFactorSetupError,
	redirectToTwoFactorSetup,
} from "~/lib/two-factor";
import { fetchWithReadTimeout } from "./read-timeout";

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
					if (isTwoFactorSetupError(error)) redirectToTwoFactorSetup();
					const devopsArea = devopsAreaOfError(error);
					if (devopsArea && op.type !== "subscription") {
						askForDevopsAccess(devopsArea, op.type === "mutation");
					}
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

const signInRequirementLink: TRPCLink<AppRouter> =
	() =>
	({ next, op }) =>
		observable((observer) =>
			next(op).subscribe({
				next: (value) => observer.next(value),
				complete: () => observer.complete(),
				error: (error) => {
					if (
						isSignInRequirementError(error) &&
						window.location.pathname !== SIGN_IN_REQUIREMENT_PATH
					) {
						window.location.assign(SIGN_IN_REQUIREMENT_PATH);
					}
					observer.error(error);
				},
			}),
		);

export const links =
	typeof window !== "undefined"
		? [
				signInRequirementLink,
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
						// Reads are streamed: every query in a batch resolves as soon as its own result is
						// ready, so one slow server check no longer holds up, or times out, the fast queries
						// that happened to share its batch. Mutations stay on the plain batch link.
						false: splitLink({
							condition: (op) => op.type === "query",
							true: httpBatchStreamLink({
								url: `${getBaseUrl()}/api/trpc`,
								transformer: superjson,
								fetch: fetchWithReadTimeout,
								...BATCH_LIMITS,
							}),
							false: httpBatchLink({
								url: `${getBaseUrl()}/api/trpc`,
								transformer: superjson,
								fetch: fetchWithReadTimeout,
								...BATCH_LIMITS,
							}),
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
