import { formatDistanceToNow } from "date-fns";
import { Copy, Unplug } from "lucide-react";
import { toast } from "sonner";
import { DialogAction } from "~/components/shared/dialog-action";
import { SettingRow, Tile } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { api } from "~/utils/api";

const fail = (error: { message: string }) => toast.error(error.message);

/** Apps that signed in to the MCP server as this person, instead of with a key. */
export const AppConnections = () => {
	const utils = api.useUtils();
	const { data: me } = api.user.get.useQuery();
	const { data: settings } = api.mcp.settings.useQuery();
	const { data: connections } = api.mcp.connections.useQuery();
	const update = api.mcp.updateSettings.useMutation({
		onSuccess: () => utils.mcp.settings.invalidate(),
		onError: fail,
	});
	const revoke = api.mcp.revokeConnection.useMutation({
		onSuccess: async () => {
			toast.success("App disconnected");
			await utils.mcp.connections.invalidate();
		},
		onError: fail,
	});
	if (!settings || (!settings.enabled && me?.role !== "owner")) return null;

	return (
		<Tile
			span={12}
			title="Apps that sign in"
			description="Claude, ChatGPT and other apps can connect with your Dokploy login instead of a key. They can do what you can, nothing more."
		>
			<div className="flex flex-col divide-y divide-border/60">
				{me?.role === "owner" && (
					<SettingRow
						htmlFor="mcp-app-sign-in"
						label="Let apps sign in"
						description={
							settings.url
								? "Each person approves an app before it gets access."
								: "Needs a domain with HTTPS for Dokploy first."
						}
						control={
							<Switch
								id="mcp-app-sign-in"
								checked={settings.enabled}
								disabled={
									update.isPending || (!settings.enabled && !settings.url)
								}
								onCheckedChange={(enabled) => update.mutate({ enabled })}
							/>
						}
					/>
				)}
				{settings.enabled && settings.url && (
					<SettingRow
						label="Address"
						description={
							<code className="font-mono text-xs break-all">
								{settings.url}
							</code>
						}
						control={
							<Button
								variant="ghost"
								size="icon"
								className="size-8 text-muted-foreground"
								aria-label="Copy the address"
								onClick={async () => {
									await navigator.clipboard.writeText(settings.url ?? "");
									toast.success("Copied");
								}}
							>
								<Copy className="size-4" />
							</Button>
						}
					/>
				)}
				{connections?.map((connection) => (
					<SettingRow
						key={connection.id}
						label={connection.clientName}
						description={[
							connection.organizationName,
							connection.createdAt &&
								`connected ${formatDistanceToNow(new Date(connection.createdAt), { addSuffix: true })}`,
						]
							.filter(Boolean)
							.join(" · ")}
						control={
							<DialogAction
								title={`Disconnect ${connection.clientName}?`}
								description="It loses access right away and has to ask you again."
								type="destructive"
								onClick={() => revoke.mutate({ id: connection.id })}
							>
								<Button
									variant="ghost"
									size="icon"
									className="size-8 text-muted-foreground hover:text-destructive"
									aria-label={`Disconnect ${connection.clientName}`}
								>
									<Unplug className="size-4" />
								</Button>
							</DialogAction>
						}
					/>
				))}
				{settings.enabled && connections?.length === 0 && (
					<p className="py-3 text-[13px] text-muted-foreground">
						No apps connected yet.
					</p>
				)}
			</div>
		</Tile>
	);
};
