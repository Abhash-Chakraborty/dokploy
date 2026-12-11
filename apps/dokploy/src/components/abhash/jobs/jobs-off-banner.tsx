import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";

/**
 * Shown where a button only queues a background job, so nobody presses
 * "Run now" and waits on a job no worker will pick up.
 */
export const JobsOffBanner = ({ feature }: { feature: string }) => {
	const utils = api.useUtils();
	const { data: status } = api.abhashJobs.status.useQuery();
	const { data: me } = api.user.get.useQuery();
	const setEnabled = api.abhashJobs.setEnabled.useMutation({
		onSuccess: () => {
			toast.success("Background jobs are on");
			void utils.abhashJobs.invalidate();
		},
		onError: (e) => toast.error(e.message),
	});
	if (!status || status.enabled) return null;
	const isOwner = me?.role === "owner";

	return (
		<AlertBlock type="warning">
			<span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
				<span>
					{feature} run as background jobs, which are off.
					{isOwner ? "" : " Ask the owner to turn them on."}
				</span>
				{isOwner && (
					<Button
						size="sm"
						variant="outline"
						isLoading={setEnabled.isPending}
						onClick={() => setEnabled.mutate({ enabled: true })}
					>
						Turn on
					</Button>
				)}
			</span>
		</AlertBlock>
	);
};
