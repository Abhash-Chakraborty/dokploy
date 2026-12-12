import { createFileRoute, redirect } from "@tanstack/react-router";
import { CiJobPage } from "~/components/abhash/ci/ci-job";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/ci/jobs/$jobId")({
	beforeLoad: async ({ context }) => {
		const permissions = await context.trpc.user.getPermissions
			.ensureData()
			.catch(() => null);
		if (permissions && !permissions.deployment.read) {
			throw redirect({ to: "/dashboard/home" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "CI job"),
	component: CiJobRoute,
});

function CiJobRoute() {
	const { jobId } = Route.useParams();
	return <CiJobPage jobId={jobId} />;
}
