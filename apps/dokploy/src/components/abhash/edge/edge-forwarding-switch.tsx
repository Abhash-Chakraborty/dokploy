import { toast } from "sonner";
import { Label } from "~/components/ui/label";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

export const useEdgeForwarded = (serverId: string | null | undefined) => {
	const { data } = api.fleet.edgeServers.useQuery(undefined, {
		enabled: !!serverId,
		staleTime: 60_000,
	});
	return !!serverId && (data ?? []).includes(serverId);
};

export const EdgeForwardingSwitch = ({ serverId }: { serverId: string }) => {
	const utils = api.useUtils();
	const forwarded = useEdgeForwarded(serverId);
	const save = api.fleet.setEdgeForwarding.useMutation();

	const toggle = async (enabled: boolean) => {
		try {
			const result = await save.mutateAsync({ serverId, enabled });
			await utils.fleet.edgeServers.invalidate();
			const count = `${result.services} ${result.services === 1 ? "service" : "services"}`;
			toast.success(
				!enabled
					? "Domains route to this server directly again"
					: result.services > 0
						? `Domains of ${count} now route through the main server`
						: "New domains on this server will route through the main server",
			);
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Could not change routing",
			);
		}
	};

	return (
		<div className="flex flex-row items-center justify-between gap-4 py-3 border-b border-border/60 last:border-b-0">
			<div className="space-y-0.5">
				<Label htmlFor={`edge-${serverId}`}>
					Route domains through the main server
				</Label>
				<p className="text-[0.8rem] text-muted-foreground">
					The main server's Traefik takes this server's domains and passes them
					on over the mesh, so their DNS can point at the main server.
				</p>
			</div>
			<Switch
				id={`edge-${serverId}`}
				checked={forwarded}
				disabled={save.isPending}
				onCheckedChange={toggle}
			/>
		</div>
	);
};
