import copy from "copy-to-clipboard";
import { ServerIcon } from "lucide-react";
import { toast } from "sonner";
import { EmptyState } from "~/components/shared/layout";
import { PageContainer, PageHeader } from "~/components/shared/page-header";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { api } from "~/utils/api";
import { ReservedBadge } from "./reserved";

const ROLE_LABEL: Record<string, string> = {
	deploy: "deploy",
	build: "build",
	both: "build + deploy",
};

/**
 * The Servers page for members who hold server grants but can't read servers
 * through their organization role: the granted servers, read-only.
 */
export const GrantedServers = () => {
	const { data, isPending } = api.server.granted.useQuery();
	const servers = data ?? [];

	return (
		<PageContainer>
			<PageHeader
				title="Servers"
				description="Servers you were granted. Your services can run on them; an admin manages them."
			/>
			{isPending ? (
				<ListSkeleton />
			) : servers.length === 0 ? (
				<EmptyState
					icon={ServerIcon}
					title="No servers granted"
					description="An admin can grant you a server under Members & access."
				/>
			) : (
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Name</TableHead>
							<TableHead>Address</TableHead>
							<TableHead>Status</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{servers.map((server) => (
							<TableRow key={server.serverId}>
								<TableCell className="py-3">
									<span className="flex min-w-0 items-center gap-2">
										<span className="truncate font-medium">{server.name}</span>
										<Badge variant="secondary" className="text-[10px]">
											{ROLE_LABEL[server.serverType] ?? server.serverType}
										</Badge>
										{server.reserved && <ReservedBadge />}
									</span>
								</TableCell>
								<TableCell>
									<button
										type="button"
										className="font-mono text-xs text-muted-foreground hover:text-foreground"
										title="Copy address"
										onClick={() => {
											copy(server.ipAddress);
											toast.success("Address copied");
										}}
									>
										{server.ipAddress}
									</button>
								</TableCell>
								<TableCell>
									<Badge
										variant={server.serverStatus === "active" ? "green" : "red"}
										className="text-[10px]"
									>
										{server.serverStatus}
									</Badge>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
		</PageContainer>
	);
};
