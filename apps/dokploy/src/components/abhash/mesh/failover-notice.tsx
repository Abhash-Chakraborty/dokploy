import { AlertBlock } from "~/components/shared/alert-block";
import { Badge } from "~/components/ui/badge";

/** What the server row stores while Dokploy uses a failover path. */
export type ConnectPath = {
	address: string;
	network: string | null;
	preferredAddress: string;
	preferredNetwork: string | null;
	reason: string;
	since: string;
};

const via = (path: ConnectPath) => path.network ?? "the public address";

/** "NetBird isn't reachable for saits-ops; using Tailscale." */
export const failoverText = (name: string, path: ConnectPath) =>
	`${path.preferredNetwork ?? path.preferredAddress} isn't reachable for ${name}; using ${via(path)}.`;

/** A banner for every server Dokploy currently reaches over a failover path. */
export const FailoverNotice = ({
	servers,
	className,
}: {
	servers: { name: string; connectPath: ConnectPath | null | undefined }[];
	className?: string;
}) => {
	const failing = servers.filter(
		(row): row is { name: string; connectPath: ConnectPath } =>
			!!row.connectPath,
	);
	if (failing.length === 0) return null;
	return (
		<AlertBlock type="warning" className={className}>
			{failing.map((row) => failoverText(row.name, row.connectPath)).join("\n")}
		</AlertBlock>
	);
};

/** A small badge for a server row reached over a failover path. */
export const FailoverBadge = ({
	name,
	path,
}: {
	name: string;
	path: ConnectPath | null | undefined;
}) =>
	path ? (
		<Badge
			variant="orange"
			className="text-[10px]"
			title={`${failoverText(name, path)} ${path.reason}`.trim()}
		>
			via {via(path)}
		</Badge>
	) : null;
