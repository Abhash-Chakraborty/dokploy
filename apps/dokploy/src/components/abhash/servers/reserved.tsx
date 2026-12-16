import { toast } from "sonner";
import { Badge } from "~/components/ui/badge";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

export const ReservedBadge = () => (
	<Badge
		variant="blue"
		className="text-[10px]"
		title="Only admins and people granted this server can deploy to it"
	>
		Reserved
	</Badge>
);

/** Admin-only: keeps a server out of what organization-wide grants give. */
export const ReservedServerSwitch = ({ serverId }: { serverId: string }) => {
	const utils = api.useUtils();
	const { data: auth } = api.user.get.useQuery();
	const { data: current } = api.server.one.useQuery({ serverId });
	const save = api.server.setReserved.useMutation();
	if (auth?.role !== "owner" && auth?.role !== "admin") return null;

	const toggle = async (reserved: boolean) => {
		try {
			await save.mutateAsync({ serverId, reserved });
			await Promise.all([
				utils.server.one.invalidate({ serverId }),
				utils.server.all.invalidate(),
			]);
			toast.success(reserved ? "Server reserved" : "Server no longer reserved");
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Could not change the server",
			);
		}
	};

	return (
		<div className="flex flex-row items-center justify-between gap-4 py-3 border-b border-border/60 last:border-b-0">
			<div className="space-y-0.5">
				<Label htmlFor={`reserved-${serverId}`}>Reserved</Label>
				<p className="text-[0.8rem] text-muted-foreground">
					Only admins and people granted this server can deploy to it.
				</p>
			</div>
			<Switch
				id={`reserved-${serverId}`}
				checked={!!current?.reserved}
				disabled={save.isPending || !current}
				onCheckedChange={toggle}
			/>
		</div>
	);
};
