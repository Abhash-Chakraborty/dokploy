import { createFileRoute } from "@tanstack/react-router";
import {
	AuthHeading,
	OnboardingLayout,
} from "~/components/layouts/onboarding-layout";
import { Button } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";

export const Route = createFileRoute("/accept-invitation/$acceptInvitation")({
	component: AcceptInvitation,
});

function AcceptInvitation() {
	const { acceptInvitation: invitationId } = Route.useParams();

	return (
		<OnboardingLayout>
			<AuthHeading
				title="Accept the invitation"
				description="Join the organization you were invited to."
			/>
			<Button
				className="w-full"
				onClick={async () => {
					const result = await authClient.organization.acceptInvitation({
						invitationId,
					});
					console.log(result);
				}}
			>
				Accept invitation
			</Button>
		</OnboardingLayout>
	);
}
