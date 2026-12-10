import copy from "copy-to-clipboard";
import { CopyIcon } from "lucide-react";
import { toast } from "sonner";
import { KeyValue, KeyValueList } from "~/components/shared/layout";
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
				description="The machine Dokploy runs on: its address, version and upkeep."
				actions={
					<>
						<ShowDokployActions />
						<ShowTraefikActions />
						<ShowStorageActions />
					</>
				}
			/>
			<KeyValueList>
				<KeyValue label="Server IP">
					<span className="font-mono text-[13px]">{serverIp ?? "Not set"}</span>
					{serverIp && (
						<Button
							variant="ghost"
							size="icon-sm"
							className="-my-1"
							aria-label="Copy server IP"
							onClick={() => {
								copy(serverIp);
								toast.success("Copied to clipboard");
							}}
						>
							<CopyIcon className="size-3.5" />
						</Button>
					)}
				</KeyValue>
				<KeyValue label="Version">
					<span className="font-mono text-[13px]">{dokployVersion}</span>
					<UpdateServer />
				</KeyValue>
			</KeyValueList>
			<ToggleDockerCleanup />
		</PageContainer>
	);
};
