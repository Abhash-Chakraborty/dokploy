import { createFileRoute, redirect } from "@tanstack/react-router";
import { CiRunPage } from "~/components/abhash/ci/ci-job";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/ci/run/$runRef")({
	validateSearch: (search: Record<string, unknown>): { job?: string } => ({
		job: typeof search.job === "string" ? search.job : undefined,
	}),
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.deployment.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "CI run"),
	component: CiRunRoute,
});

function CiRunRoute() {
	const { runRef } = Route.useParams();
	const { job } = Route.useSearch();
	return <CiRunPage runRef={runRef} jobId={job} />;
}
