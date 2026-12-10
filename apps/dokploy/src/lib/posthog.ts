import type { PostHog } from "posthog-js";

// posthog-js is ~300 KB and only runs on Dokploy Cloud, so it is fetched on demand instead of
// shipping in the entry chunk of every self-hosted install.
let instance: PostHog | undefined;

export const loadPostHog = async () => {
	instance ??= (await import("posthog-js")).default;
	return instance;
};

export const loadedPostHog = () => (instance?.__loaded ? instance : undefined);
