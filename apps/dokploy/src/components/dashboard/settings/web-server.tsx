import copy from "copy-to-clipboard";
import { CopyIcon } from "lucide-react";
import { toast } from "sonner";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { api } from "~/utils/api";
import { ShowDokployActions } from "./servers/actions/show-dokploy-actions";
import { ShowStorageActions } from "./servers/actions/show-storage-actions";
import { ShowTraefikActions } from "./servers/actions/show-traefik-actions";
import { ToggleDockerCleanup } from "./servers/actions/toggle-docker-cleanup";
import { UpdateServer } from "./web-server/update-server";

export const WebServer = () => {
	const { data: webServerSettings } =
		api.settings.getWebServerSettings.useQuery();
	const { data: dokployVersion } = api.settings.getDokployVersion.useQuery();
	const serverIp = webServerSettings?.serverIp;

	return (
		<PageContainer className="gap-4">
			<PageHeader
				title="Dokploy server"
				description="Reload or clean the web server."
				actions={
					<>
						<ShowDokployActions />
						<ShowTraefikActions />
						<ShowStorageActions />
					</>
				}
			/>
			<dl className="divide-y divide-border border-y text-sm">
				<div className="flex min-h-11 items-center justify-between gap-4 py-1.5">
					<dt className="text-muted-foreground">Server IP</dt>
					<dd className="flex items-center gap-1 font-mono text-[13px]">
						{serverIp ?? "Not set"}
						{serverIp && (
							<Button
								variant="ghost"
								size="icon-sm"
								aria-label="Copy server IP"
								onClick={() => {
									copy(serverIp);
									toast.success("Copied to clipboard");
								}}
							>
								<CopyIcon className="size-3.5" />
							</Button>
						)}
					</dd>
				</div>
				<div className="flex min-h-11 items-center justify-between gap-4 py-1.5">
					<dt className="text-muted-foreground">Version</dt>
					<dd className="flex items-center gap-3">
						<span className="font-mono text-[13px]">{dokployVersion}</span>
						<UpdateServer />
					</dd>
				</div>
				<div className="flex min-h-11 items-center py-1.5">
					<ToggleDockerCleanup />
				</div>
			</dl>
		</PageContainer>
	);
};
