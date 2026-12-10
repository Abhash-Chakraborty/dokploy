import { createFileRoute, redirect } from "@tanstack/react-router";
import { ScimSettings } from "~/components/abhash/auth/scim-settings";
import { SsoSettings } from "~/components/abhash/auth/sso-settings";
import { ForwardAuthSettings } from "~/components/abhash/forward-auth/forward-auth-settings";
import { LoginMethods } from "~/components/dashboard/settings/web-server/login-methods";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/authentication")({
	beforeLoad: async ({ context }) => {
		const isCloud = await context.trpc.settings.isCloud.ensureData();
		const member = await context.trpc.user.get.ensureData().catch(() => null);
		if (isCloud || (member?.role !== "owner" && member?.role !== "admin")) {
			throw redirect({ to: "/dashboard/settings/profile" });
		}
	},
	head: ({ matches }) => pageTitle(matches, "Authentication"),
	component: Page,
});

function Page() {
	return (
		<PageContainer>
			<PageHeader
				title="Authentication"
				description="How people sign in: login methods, single sign-on and its group mappings."
			/>
			<LoginMethods />
			<SsoSettings />
			<ScimSettings />
			<ForwardAuthSettings />
		</PageContainer>
	);
}
