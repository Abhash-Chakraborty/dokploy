import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { Bento, Tile } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { AccessChangePreview } from "./access-change-preview";

/** Owner-only switch for the per-project access engine. */
export const EngineSwitch = () => {
	const utils = api.useUtils();
	const { data: me } = api.user.get.useQuery();
	const { data: status } = api.access.status.useQuery();
	const setEnabled = api.access.setEnabled.useMutation();
	const applyFlags = api.access.applyFlags.useMutation();
	if (me?.role !== "owner" || !status) return null;

	const toggle = async (enabled: boolean) => {
		await setEnabled
			.mutateAsync({ enabled })
			.then(async (r) => {
				await utils.invalidate();
				toast.success(
					enabled
						? `Per-project access is on (${r.mirroredMembers} members carried over)`
						: "Per-project access is off; the legacy permissions apply again",
				);
			})
			.catch((error: Error) => toast.error(error.message));
	};

	const apply = async () => {
		await applyFlags
			.mutateAsync()
			.then(async () => {
				await utils.invalidate();
				toast.success("Menus and buttons now follow each member's grants");
			})
			.catch((error: Error) => toast.error(error.message));
	};

	const pendingFlags = status.rbacV2 && !status.flagsApplied;

	return (
		<Bento>
			<Tile
				span={12}
				title="Per-project access and teams"
				bodyClassName="pb-1"
				description={
					pendingFlags
						? "On, but menus and buttons still follow the old per-member settings. Review who that changes, then apply."
						: status.rbacV2
							? "On. Members get roles per project, environment or service, directly or through a team."
							: "Roles per project. Review who it changes before turning it on."
				}
				actions={
					status.rbacV2 ? (
						<div className="flex flex-wrap items-center gap-2">
							{pendingFlags && (
								<AccessChangePreview
									confirmLabel="Apply"
									onConfirm={apply}
									isPending={applyFlags.isPending}
								>
									<Button size="sm">Review and apply</Button>
								</AccessChangePreview>
							)}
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
						</div>
					) : (
						<AccessChangePreview
							confirmLabel="Turn on"
							onConfirm={() => toggle(true)}
							isPending={setEnabled.isPending}
						>
							<Button size="sm">Review and turn on</Button>
						</AccessChangePreview>
					)
				}
			/>
		</Bento>
	);
};
