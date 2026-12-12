import { createFileRoute, redirect } from "@tanstack/react-router";

// CI runners moved into the CI page; old links and bookmarks land there.
export const Route = createFileRoute("/dashboard/settings/ci-runners")({
	beforeLoad: () => {
		throw redirect({ to: "/dashboard/ci", search: { tab: "runners" } });
	},
});
