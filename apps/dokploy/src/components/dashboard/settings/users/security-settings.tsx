import { toast } from "sonner";
import { Bento, Tile } from "~/components/shared/layout";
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

	// One setting across the full width: the switch leads so it stays beside its label.
	return (
		<Bento>
			<Tile
				span={12}
				title="Security"
				description="Security settings for this organization."
			>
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
							Members must confirm their identity (password, passkey or signing
							in again) before deleting resources or changing access.
							Verification lasts 5 minutes. API keys are not affected.
						</p>
					</div>
				</div>
			</Tile>
		</Bento>
	);
};
