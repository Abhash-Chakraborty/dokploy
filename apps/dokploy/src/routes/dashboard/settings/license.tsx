import { createFileRoute, redirect } from "@tanstack/react-router";
import { AbhashLicenseSettings } from "~/components/abhash/license/abhash-license-settings";
import { PageContainer } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/license")({
	beforeLoad: async ({ context }) => {
		const user = await context.trpc.user.get.ensureData().catch(() => null);
		if (user?.role !== "owner") {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "License"),
	component: Page,
});

function Page() {
	return (
		<PageContainer>
			<AbhashLicenseSettings />
		</PageContainer>
	);
}
