import { toast } from "sonner";
import { Bento, Tile } from "~/components/shared/layout";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";
import { SignInRequirementSettings } from "./sign-in-requirement-settings";

const errorMessage = (error: unknown, fallback: string) =>
	error instanceof Error ? error.message : fallback;

export const SecuritySettings = () => {
	const utils = api.useUtils();
	const { data: organization, refetch } = api.organization.active.useQuery();
	const { mutateAsync, isPending } =
		api.organization.updateSensitiveActionVerification.useMutation();
	const { data: twoFactor } = api.access.twoFactor.status.useQuery();
	const setRequired = api.access.twoFactor.setRequired.useMutation();

	const handleToggle = async (enabled: boolean) => {
		try {
			await mutateAsync({ enabled });
			await refetch();
			toast.success(
				enabled
					? "Identity verification enabled"
					: "Identity verification disabled",
			);
		} catch (error) {
			toast.error(errorMessage(error, "Error updating identity verification"));
		}
	};

	const handleTwoFactor = async (enabled: boolean) => {
		try {
			await setRequired.mutateAsync({ enabled });
			await Promise.all([
				utils.access.twoFactor.status.invalidate(),
				utils.access.members.list.invalidate(),
			]);
			toast.success(
				enabled ? "Two-factor is now required" : "Two-factor is optional again",
			);
		} catch (error) {
			toast.error(errorMessage(error, "Error updating two-factor"));
		}
	};

	const ownFactor = !!twoFactor && (twoFactor.totp || twoFactor.passkey);

	// The switches lead so each stays beside its label.
	return (
		<Bento>
			<Tile
				span={12}
				title="Security"
				description="Security settings for this organization."
			>
				<div className="flex flex-col gap-5">
					<div className="flex items-start gap-3">
						<Switch
							id="sensitive-action-verification"
							className="mt-0.5"
							checked={!!organization?.requireSensitiveActionVerification}
							onCheckedChange={handleToggle}
							disabled={isPending || !organization}
						/>
						<div className="flex min-w-0 flex-col gap-0.5">
							<label
								htmlFor="sensitive-action-verification"
								className="text-sm leading-5 font-medium"
							>
								Require identity verification for sensitive actions
							</label>
							<p className="text-[13px] leading-5 text-muted-foreground">
								Members must confirm their identity (password, passkey or
								signing in again) before deleting resources or changing access.
								Verification lasts 5 minutes. API keys are not affected.
							</p>
						</div>
					</div>
					<div className="flex items-start gap-3">
						<Switch
							id="require-two-factor"
							className="mt-0.5"
							checked={!!twoFactor?.required}
							onCheckedChange={handleTwoFactor}
							disabled={
								setRequired.isPending ||
								!twoFactor ||
								(!twoFactor.required && !ownFactor)
							}
						/>
						<div className="flex min-w-0 flex-col gap-0.5">
							<label
								htmlFor="require-two-factor"
								className="text-sm leading-5 font-medium"
							>
								Require two-factor authentication
							</label>
							<p className="text-[13px] leading-5 text-muted-foreground">
								Members without an authenticator app or a passkey can only open
								the setup page until they add one. They stay signed in. Agents
								and API keys are not affected.
							</p>
							{twoFactor && !twoFactor.required && !ownFactor && (
								<p className="text-[13px] leading-5 text-muted-foreground">
									Set up two-factor for your own account first, under Account →
									Profile or Security.
								</p>
							)}
						</div>
					</div>
					<SignInRequirementSettings />
				</div>
			</Tile>
		</Bento>
	);
};
