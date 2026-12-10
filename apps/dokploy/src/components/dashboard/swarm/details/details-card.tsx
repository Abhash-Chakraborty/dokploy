import { Loader2 } from "lucide-react";
import { KeyValue, KeyValueList } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { api } from "~/utils/api";
import { ShowNodeApplications } from "../applications/show-applications";
import { ShowNodeConfig } from "./show-node-config";

export interface SwarmList {
	ID: string;
	Hostname: string;
	Availability: string;
	EngineVersion: string;
	Status: string;
	ManagerStatus: string;
	TLSStatus: string;
}

interface Props {
	node: SwarmList;
	serverId?: string;
}

export function NodeCard({ node, serverId }: Props) {
	const { data, isPending } = api.swarm.getNodeInfo.useQuery({
		nodeId: node.ID,
		serverId,
	});

	const header = (
		<header className="flex flex-wrap items-center gap-2">
			<span
				className={`size-2 shrink-0 rounded-full ${node.Status === "Ready" ? "bg-emerald-500" : "bg-red-500"}`}
				aria-hidden
			/>
			<h3 className="text-sm font-medium">{node.Hostname}</h3>
			<Badge variant="green">{node.ManagerStatus || "Worker"}</Badge>
		</header>
	);

	if (isPending) {
		return (
			<section className="flex flex-col gap-4 rounded-lg border border-border p-4">
				{header}
				<div className="flex items-center gap-2 text-sm text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					Loading node details
				</div>
			</section>
		);
	}

	return (
		<section className="flex flex-col gap-4 rounded-lg border border-border p-4">
			{header}
			<KeyValueList>
				<KeyValue label="Status">
					<span className="flex flex-wrap items-center gap-2">
						<Badge variant="green">TLS {node.TLSStatus}</Badge>
						<Badge variant="blue">{node.Availability}</Badge>
					</span>
				</KeyValue>
				<KeyValue label="Engine version">
					<span className="tabular-nums">{node.EngineVersion}</span>
				</KeyValue>
				<KeyValue label="CPU">
					<span className="tabular-nums">
						{data && (data.Description?.Resources?.NanoCPUs / 1e9).toFixed(2)}{" "}
						cores
					</span>
				</KeyValue>
				<KeyValue label="Memory">
					<span className="tabular-nums">
						{data &&
							(data.Description?.Resources?.MemoryBytes / 1024 ** 3).toFixed(
								2,
							)}{" "}
						GB
					</span>
				</KeyValue>
				<KeyValue label="IP address">
					<span className="font-mono text-[13px]">{data?.Status?.Addr}</span>
				</KeyValue>
			</KeyValueList>
			<div className="flex flex-wrap gap-2">
				<ShowNodeConfig nodeId={node.ID} serverId={serverId} />
				<ShowNodeApplications serverId={serverId} />
			</div>
		</section>
	);
}
