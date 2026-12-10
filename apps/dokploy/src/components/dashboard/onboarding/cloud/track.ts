import { loadedPostHog } from "~/lib/posthog";

// posthog-js is only initialised on Dokploy Cloud, so this is a no-op elsewhere.
export const trackOnboarding = (
	event: string,
	properties?: Record<string, string>,
) => {
	loadedPostHog()?.capture(event, properties);
};
