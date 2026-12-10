import { createFileRoute, redirect } from "@tanstack/react-router";
import { WhitelabelingForm } from "~/components/abhash/whitelabeling/whitelabeling-form";
import { PageContainer } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/whitelabeling")({
	beforeLoad: async ({ context }) => {
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if (user?.role !== "owner") {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Whitelabeling"),
	component: Page,
});

function Page() {
	return (
		<PageContainer>
			<WhitelabelingForm />
		</PageContainer>
	);
}
