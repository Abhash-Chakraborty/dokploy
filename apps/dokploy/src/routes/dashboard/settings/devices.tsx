import { createFileRoute } from "@tanstack/react-router";
import { PasskeyManager } from "~/components/dashboard/settings/profile/passkey-manager";
import { ShowSessions } from "~/components/dashboard/settings/sessions/show-sessions";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { pageTitle } from "~/lib/head";

export const Route = createFileRoute("/dashboard/settings/devices")({
	head: ({ matches }) => pageTitle(matches, "Security"),
	component: DevicesPage,
});

function DevicesPage() {
	return (
		<PageContainer>
			<PageHeader
				title="Security"
				description="Passkeys and the devices signed in to your account."
			/>
			<PasskeyManager />
			<ShowSessions />
		</PageContainer>
	);
}
