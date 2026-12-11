import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, Tile } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";

/** Owner-only switch for the per-project access engine. */
export const EngineSwitch = () => {
	const utils = api.useUtils();
	const { data: me } = api.user.get.useQuery();
	const { data: status } = api.access.status.useQuery();
	const setEnabled = api.access.setEnabled.useMutation();
	if (me?.role !== "owner" || !status) return null;

	const toggle = async (enabled: boolean) => {
		await setEnabled
			.mutateAsync({ enabled })
			.then(async (r) => {
				await utils.invalidate();
				toast.success(
					enabled
						? `Per-project access is on (${r.mirroredMembers} members carried over unchanged)`
						: "Per-project access is off; the legacy permissions apply again",
				);
			})
			.catch((error: Error) => toast.error(error.message));
	};

	return (
		<Bento>
			<Tile
				span={12}
				title="Per-project access and teams"
				bodyClassName="pb-1"
				description={
					status.rbacV2
						? "On. Members get roles per project, environment or service, directly or through a team."
						: "Roles per project. Current access carries over unchanged."
				}
				actions={
					status.rbacV2 ? (
						<DialogAction
							title="Turn off per-project access?"
							description="Per-member permissions apply again. Teams and grants are kept."
							type="destructive"
							onClick={() => toggle(false)}
						>
							<Button
								variant="outline"
								size="sm"
								isLoading={setEnabled.isPending}
							>
								Turn off
							</Button>
						</DialogAction>
					) : (
						<DialogAction
							title="Turn on per-project access?"
							description="Everyone keeps the access they have today. Reversible."
							onClick={() => toggle(true)}
						>
							<Button size="sm" isLoading={setEnabled.isPending}>
								Turn on
							</Button>
						</DialogAction>
					)
				}
			/>
		</Bento>
	);
};
