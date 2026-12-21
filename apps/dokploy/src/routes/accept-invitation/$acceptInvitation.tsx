import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useState } from "react";
import {
	AuthHeading,
	OnboardingLayout,
} from "~/components/layouts/onboarding-layout";
import { AlertBlock } from "~/components/shared/alert-block";
import { Button } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";

export const Route = createFileRoute("/accept-invitation/$acceptInvitation")({
	beforeLoad: async ({ context, params }) => {
		if (!(await context.trpc.user.signedIn.fetch().catch(() => false))) {
			throw redirect({
				to: "/",
				search: { invitation: params.acceptInvitation },
			});
		}
	},
	component: AcceptInvitation,
});

function AcceptInvitation() {
	const { acceptInvitation: invitationId } = Route.useParams();
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const accept = async () => {
		setBusy(true);
		setError(null);
		const { data, error } = await authClient.organization.acceptInvitation({
			invitationId,
		});
		if (error || !data) {
			setBusy(false);
			setError(
				error?.message ??
					"The invitation could not be accepted. It may have expired or been sent to another email.",
			);
			return;
		}
		await authClient.organization.setActive({
			organizationId: data.invitation.organizationId,
		});
		// A full load so the dashboard starts in the organization just joined.
		window.location.assign("/dashboard/home");
	};

	return (
		<OnboardingLayout>
			<AuthHeading
				title="Accept the invitation"
				description="Join the organization you were invited to."
			/>
			{error && <AlertBlock type="error">{error}</AlertBlock>}
			<Button className="w-full" onClick={accept} isLoading={busy}>
				Accept invitation
			</Button>
			<Button asChild variant="ghost" className="w-full">
				<Link to="/dashboard/home">Not now</Link>
			</Button>
		</OnboardingLayout>
	);
}
