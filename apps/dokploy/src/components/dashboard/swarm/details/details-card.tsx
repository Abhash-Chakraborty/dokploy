import { KeyValue, KeyValueList, Tile } from "~/components/shared/layout";
import { Badge } from "~/components/ui/badge";
import { Skeleton } from "~/components/ui/skeleton";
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

	const title = (
		<span className="flex min-w-0 items-center gap-2">
			<span
				className={`size-2 shrink-0 rounded-full ${node.Status === "Ready" ? "bg-emerald-500" : "bg-red-500"}`}
				aria-hidden
			/>
			<span className="truncate">{node.Hostname}</span>
		</span>
	);
	const role = <Badge variant="green">{node.ManagerStatus || "Worker"}</Badge>;
	const footer = (
		<>
			<ShowNodeConfig nodeId={node.ID} serverId={serverId} />
			<ShowNodeApplications serverId={serverId} />
		</>
	);

	if (isPending) {
		return (
			<Tile span={4} title={title} actions={role} footer={footer}>
				<div aria-hidden className="flex flex-col gap-3">
					{[64, 48, 56, 52, 60].map((width) => (
						<div key={width} className="flex items-center gap-6">
							<Skeleton className="h-3.5 w-24" />
							<Skeleton className="h-3.5" style={{ width: `${width}%` }} />
						</div>
					))}
				</div>
			</Tile>
		);
	}

	return (
		<Tile span={4} title={title} actions={role} footer={footer}>
			<KeyValueList className="grid-cols-[minmax(0,7rem)_minmax(0,1fr)]">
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
		</Tile>
	);
}
