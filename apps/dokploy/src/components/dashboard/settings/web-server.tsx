import { Link } from "@tanstack/react-router";
import copy from "copy-to-clipboard";
import { CopyIcon } from "lucide-react";
import { toast } from "sonner";
import {
	Bento,
	KeyValue,
	KeyValueList,
	SettingRow,
	Tile,
} from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { api } from "~/utils/api";
import { ShowDokployActions } from "./servers/actions/show-dokploy-actions";
import { ShowStorageActions } from "./servers/actions/show-storage-actions";
import { ShowTraefikActions } from "./servers/actions/show-traefik-actions";
import { ToggleDockerCleanup } from "./servers/actions/toggle-docker-cleanup";
import { WebDomain } from "./web-domain";
import { UpdateServer } from "./web-server/update-server";

const linkClass = "text-foreground underline underline-offset-4";

export const WebServer = () => {
	const { data: webServerSettings, isLoading } =
		api.settings.getWebServerSettings.useQuery();
	const { data: dokployVersion } = api.settings.getDokployVersion.useQuery();
	const serverIp = webServerSettings?.serverIp;

	return (
		<PageContainer className="gap-4">
			<PageHeader
				title="Dokploy server"
				description="The machine Dokploy runs on: its address, version and upkeep."
			/>
			<Bento>
				<WebDomain />
				<Tile
					span={5}
					title="Host"
					description="The address and release this Dokploy instance runs."
				>
					<KeyValueList className="grid-cols-[minmax(0,6rem)_minmax(0,1fr)]">
						<KeyValue label="Server IP">
							{isLoading ? (
								<Skeleton className="h-4 w-28" />
							) : (
								<>
									<span className="truncate font-mono text-[13px]">
										{serverIp ?? "Not set"}
									</span>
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
								</>
							)}
						</KeyValue>
						<KeyValue label="Version">
							{dokployVersion ? (
								<span className="font-mono text-[13px]">{dokployVersion}</span>
							) : (
								<Skeleton className="h-4 w-16" />
							)}
						</KeyValue>
					</KeyValueList>
					<div className="mt-auto pt-1">
						<UpdateServer />
					</div>
				</Tile>
				<Tile
					span={6}
					title="Disk upkeep"
					description="Keep Docker from filling the disk."
					bodyClassName="gap-0 divide-y divide-border/70"
				>
					<ToggleDockerCleanup />
					<SettingRow
						label="Free space now"
						description="Reclaim space or remove unused images, volumes, stopped containers and build cache in one go."
						control={<ShowStorageActions />}
					/>
				</Tile>
				<Tile
					span={6}
					title="Services"
					description="Dokploy and the Traefik proxy that routes every domain."
					bodyClassName="gap-0 divide-y divide-border/70"
					footer={
						<p className="text-[13px] text-muted-foreground">
							Backups of Dokploy itself are on{" "}
							<Link
								to="/dashboard/backups"
								hash="dokploy-backups"
								className={linkClass}
							>
								Backups
							</Link>
							; Docker, Swarm and Traefik checks are on{" "}
							<Link to="/dashboard/system-health" className={linkClass}>
								System health
							</Link>
							.
						</p>
					}
				>
					<SettingRow
						label="Dokploy"
						description="Reload, view logs, GPU support, server IP, panel port and the deployment queue."
						control={<ShowDokployActions />}
					/>
					<SettingRow
						label="Traefik"
						description="Reload, view logs, environment, dashboard, port mappings and version."
						control={<ShowTraefikActions />}
					/>
				</Tile>
			</Bento>
		</PageContainer>
	);
};
