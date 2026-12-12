import { shortId } from "@dokploy/server/utils/docker/container-disk";
import { appGroupOf } from "@dokploy/server/utils/docker/container-groups";
import type { ColumnDef } from "@tanstack/react-table";
import copy from "copy-to-clipboard";
import { ArrowUpDown, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { ShowContainerConfig } from "../config/show-container-config";
import { FilesExplorerModal } from "../files/files-explorer-modal";
import { ShowDockerModalLogs } from "../logs/show-docker-modal-logs";
import { ShowContainerMounts } from "../mounts/show-container-mounts";
import { ShowContainerNetworks } from "../networks/show-container-networks";
import { RemoveContainerDialog } from "../remove/remove-container";
import { DockerTerminalModal } from "../terminal/docker-terminal-modal";
import { UploadFileModal } from "../upload/upload-file-modal";
import { type ContainersTableMeta, DiskSize } from "./disk-size";
import type { Container } from "./show-containers";

/** The search box matches a container's name or the app it belongs to. */
export const matchesContainer = (container: Container, query: string) => {
	const needle = query.trim().toLowerCase();
	if (!needle) return true;
	if (container.name.toLowerCase().includes(needle)) return true;
	return !!appGroupOf(container)?.key.toLowerCase().includes(needle);
};

export const columns: ColumnDef<Container>[] = [
	{
		accessorKey: "name",
		filterFn: (row, _columnId, value) =>
			matchesContainer(row.original, String(value ?? "")),
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					className="-ml-3 h-8"
					onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
				>
					Name
					<ArrowUpDown className="size-3.5 text-muted-foreground" />
				</Button>
			);
		},
		cell: ({ row }) => {
			return <div>{row.getValue("name")}</div>;
		},
	},
	{
		accessorKey: "state",
		filterFn: "equals",
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					className="-ml-3 h-8"
					onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
				>
					State
					<ArrowUpDown className="size-3.5 text-muted-foreground" />
				</Button>
			);
		},
		cell: ({ row }) => {
			const value = row.getValue("state") as string;
			return (
				<div className="capitalize">
					<Badge
						variant={
							value === "running"
								? "default"
								: value === "exited" || value === "dead"
									? "destructive"
									: "secondary"
						}
					>
						{value}
					</Badge>
				</div>
			);
		},
	},
	{
		accessorKey: "status",
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					className="-ml-3 h-8"
					onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
				>
					Status
					<ArrowUpDown className="size-3.5 text-muted-foreground" />
				</Button>
			);
		},
		cell: ({ row }) => {
			return <div className="capitalize">{row.getValue("status")}</div>;
		},
	},
	{
		accessorKey: "image",
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					className="-ml-3 h-8"
					onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
				>
					Image
					<ArrowUpDown className="size-3.5 text-muted-foreground" />
				</Button>
			);
		},
		cell: ({ row }) => <div className="lowercase">{row.getValue("image")}</div>,
	},
	{
		accessorKey: "ports",
		header: ({ column }) => {
			return (
				<Button
					variant="ghost"
					className="-ml-3 h-8"
					onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
				>
					Ports
					<ArrowUpDown className="size-3.5 text-muted-foreground" />
				</Button>
			);
		},
		cell: ({ row }) => {
			const value = row.getValue("ports") as string;
			return (
				<div className="max-w-[16rem] truncate lowercase" title={value}>
					{value}
				</div>
			);
		},
	},
	{
		id: "disk",
		header: "Disk",
		enableSorting: false,
		cell: ({ row, table }) => {
			const meta = table.options.meta as ContainersTableMeta | undefined;
			return (
				<DiskSize
					meta={meta}
					disks={[meta?.disk?.[shortId(row.original.containerId)]]}
				/>
			);
		},
	},
	{
		id: "actions",
		enableHiding: false,
		cell: ({ row }) => {
			const container = row.original;

			return (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="ghost" className="h-8 w-8 p-0">
							<span className="sr-only">Open menu</span>
							<MoreHorizontal className="h-4 w-4" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuLabel>Actions</DropdownMenuLabel>
						<DropdownMenuItem
							onClick={() => {
								copy(container.containerId);
								toast.success("Container ID copied to clipboard");
							}}
						>
							Copy Container ID
						</DropdownMenuItem>
						<ShowDockerModalLogs
							containerId={container.containerId}
							serverId={container.serverId}
						>
							View Logs
						</ShowDockerModalLogs>
						<ShowContainerConfig
							containerId={container.containerId}
							serverId={container.serverId || ""}
						/>
						<ShowContainerMounts
							containerId={container.containerId}
							serverId={container.serverId || ""}
						/>
						<ShowContainerNetworks
							containerId={container.containerId}
							serverId={container.serverId || ""}
						/>
						<DockerTerminalModal
							containerId={container.containerId}
							serverId={container.serverId || ""}
						>
							Terminal
						</DockerTerminalModal>
						<FilesExplorerModal
							containerId={container.containerId}
							serverId={container.serverId || undefined}
						>
							Browse Files
						</FilesExplorerModal>
						<UploadFileModal
							containerId={container.containerId}
							serverId={container.serverId || undefined}
						>
							Upload File
						</UploadFileModal>
						<RemoveContainerDialog
							containerId={container.containerId}
							serverId={container.serverId ?? undefined}
						/>
					</DropdownMenuContent>
				</DropdownMenu>
			);
		},
	},
];
