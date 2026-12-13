import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { Enable2FA } from "~/components/dashboard/settings/profile/enable-2fa";
import { PasskeyManager } from "~/components/dashboard/settings/profile/passkey-manager";
import {
	AuthHeading,
	OnboardingLayout,
} from "~/components/layouts/onboarding-layout";
import { AlertBlock } from "~/components/shared/alert-block";
import { resetPostHog } from "~/components/shared/analytics";
import { Button } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";
import { pageTitle } from "~/lib/head";
import { api } from "~/utils/api";

export const Route = createFileRoute("/two-factor-setup")({
	ssr: false,
	beforeLoad: async ({ context }) => {
		const session = await context.trpc.user.session.fetch().catch(() => null);
		if (!session) throw redirect({ to: "/" });
	},
	head: ({ matches }) => pageTitle(matches, "Set up two-factor"),
	component: TwoFactorSetupPage,
});

function TwoFactorSetupPage() {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	// Polled so the page notices a passkey or code added in the dialogs below.
	const { data: status } = api.access.twoFactor.status.useQuery(undefined, {
		refetchInterval: (query) => (query.state.data?.mustSetUp ? 3000 : false),
	});
	const { data: hasPassword } = api.user.hasPassword.useQuery();

	const signOut = async () => {
		await authClient.signOut();
		resetPostHog();
		queryClient.clear();
		await navigate({ to: "/" });
	};

	const done = status && !status.mustSetUp;

	return (
		<OnboardingLayout>
			<AuthHeading
				title="Set up two-factor"
				description="This organization asks everyone to use a second factor when they sign in. Add an authenticator app or a passkey to continue."
			/>
			{done ? (
				<>
					<AlertBlock type="success">
						You're set up. Your account now has{" "}
						{status.totp && status.passkey
							? "an authenticator app and a passkey"
							: status.totp
								? "an authenticator app"
								: "a passkey"}
						.
					</AlertBlock>
					<Button
						className="w-full"
						onClick={() => {
							// A full load, so nothing cached from the blocked requests stays.
							window.location.assign("/dashboard/home");
						}}
					>
						Continue to the dashboard
					</Button>
				</>
			) : (
				<div className="flex flex-col gap-6">
					<div className="flex items-center justify-between gap-4 rounded-lg border p-4">
						<div className="flex min-w-0 flex-col gap-0.5">
							<p className="text-sm font-medium">Authenticator app</p>
							<p className="text-[13px] text-muted-foreground">
								{hasPassword === false
									? "Needs a password on your account. Use a passkey instead."
									: "A 6-digit code from an app like 1Password or Google Authenticator."}
							</p>
						</div>
						{hasPassword !== false && <Enable2FA />}
					</div>
					<PasskeyManager />
				</div>
			)}
			<button
				type="button"
				onClick={signOut}
				className="w-fit text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
			>
				Sign out
			</button>
		</OnboardingLayout>
	);
}
