import { toast } from "sonner";
import { Section, SettingRow } from "~/components/shared/layout";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

export const SecuritySettings = () => {
	const { data: organization, refetch } = api.organization.active.useQuery();
	const { mutateAsync, isPending } =
		api.organization.updateSensitiveActionVerification.useMutation();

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
			toast.error(
				error instanceof Error
					? error.message
					: "Error updating identity verification",
			);
		}
	};

	return (
		<Section
			title="Security"
			description="Security settings for this organization."
		>
			<SettingRow
				htmlFor="sensitive-action-verification"
				label="Require identity verification for sensitive actions"
				description="Members must confirm their identity (password, passkey or signing in again) before deleting resources or changing access. Verification lasts 5 minutes. API keys are not affected."
				control={
					<Switch
						id="sensitive-action-verification"
						checked={!!organization?.requireSensitiveActionVerification}
						onCheckedChange={handleToggle}
						disabled={isPending || !organization}
					/>
				}
			/>
		</Section>
	);
};
