import { useNavigate, useRouterState } from "@tanstack/react-router";
import { lazy, Suspense, useEffect } from "react";
import { api } from "~/utils/api";
import { useWhitelabeling } from "~/utils/hooks/use-whitelabeling";
import { DevopsPageBanner } from "../abhash/devops/devops-request";
import { AssistantProvider } from "../assistant/assistant-context";
import { useHubSpotChat } from "../shared/analytics";
import { RouteErrorBoundary } from "../shared/route-error-boundary";
import Page from "./side";

// Rarely opened, and they pull in the form, billing and markdown libraries:
// fetched after the page is interactive instead of before it.
const ImpersonationBar = lazy(() =>
	import("../dashboard/impersonation/impersonation-bar").then((m) => ({
		default: m.ImpersonationBar,
	})),
);
const AiSidebar = lazy(() =>
	import("../shared/ai-sidebar").then((m) => ({ default: m.AiSidebar })),
);

const PAGES_WITHOUT_PLAN = [
	"/dashboard/settings/billing",
	"/dashboard/settings/profile",
];

interface Props {
	children: React.ReactNode;
	metaName?: string;
}

export const DashboardLayout = ({ children, metaName }: Props) => {
	const navigate = useNavigate();
	const pathname = useRouterState({
		select: (s) => (s.resolvedLocation ?? s.location).pathname,
	});
	const { data: haveRootAccess } = api.user.haveRootAccess.useQuery();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { config: whitelabeling } = useWhitelabeling();
	const appName = whitelabeling?.appName || "Dokploy";
	const { data: currentPlan } = api.stripe.getCurrentPlan.useQuery(undefined, {
		enabled: isCloud === true,
		refetchOnWindowFocus: false,
		refetchOnMount: false,
		refetchOnReconnect: false,
	});

	const isChatEnabled = isCloud === true && currentPlan === "startup";
	useHubSpotChat(isChatEnabled);

	const { data: onboardingStatus } = api.project.onboardingStatus.useQuery();
	// The first-run guide leaves Settings reachable: an owner sets up members,
	// sign-in and servers before there is a project. A missing plan still blocks.
	const shouldRedirectToOnboarding =
		pathname !== "/dashboard/home" &&
		!PAGES_WITHOUT_PLAN.includes(pathname) &&
		((onboardingStatus?.shouldShowOnboarding === true &&
			!pathname.startsWith("/dashboard/settings/")) ||
			onboardingStatus?.requiresPlan === true);

	useEffect(() => {
		if (shouldRedirectToOnboarding) {
			navigate({ to: "/dashboard/home", replace: true });
		}
	}, [shouldRedirectToOnboarding, navigate]);

	if (shouldRedirectToOnboarding) {
		return null;
	}

	return (
		<AssistantProvider>
			{metaName && <title>{`${metaName} | ${appName}`}</title>}
			<Page
				aside={
					<Suspense>
						<AiSidebar />
					</Suspense>
				}
			>
				<RouteErrorBoundary>
					<DevopsPageBanner />
					{children}
				</RouteErrorBoundary>
			</Page>
			{haveRootAccess === true && (
				<Suspense>
					<ImpersonationBar />
				</Suspense>
			)}
		</AssistantProvider>
	);
};
