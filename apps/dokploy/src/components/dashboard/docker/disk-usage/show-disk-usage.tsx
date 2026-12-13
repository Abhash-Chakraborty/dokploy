"use client";

import {
	type ColumnDef,
	flexRender,
	getCoreRowModel,
	getPaginationRowModel,
	getSortedRowModel,
	type PaginationState,
	type SortingState,
	useReactTable,
} from "@tanstack/react-table";
import type { inferRouterOutputs } from "@trpc/server";
import {
	ArrowUpDown,
	Boxes,
	Database,
	HardDrive,
	Layers,
	type LucideIcon,
	Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import type { AppRouter } from "@/server/api/root";
import {
	awaitingFirstScan,
	pollWhileScanning,
	ScanStatus,
} from "~/components/abhash/docker/scan-status";
import { Stat, StatStrip } from "~/components/dashboard/analytics/observe-ui";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState, SectionHeader } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { api } from "~/utils/api";

type DiskUsageItem = NonNullable<
	inferRouterOutputs<AppRouter>["dockerDiskUsage"]["getDiskUsage"]["data"]
>[number];
type BuildCacheBase = NonNullable<
	inferRouterOutputs<AppRouter>["dockerDiskUsage"]["getBuildCache"]["data"]
>[number];
type BuildCacheRow = BuildCacheBase & { key: string };

interface Props {
	serverId?: string;
}

const STAT_CARDS: { type: string; title: string; icon: LucideIcon }[] = [
	{ type: "Images", title: "Images", icon: Layers },
	{ type: "Containers", title: "Containers", icon: Boxes },
	{ type: "Local Volumes", title: "Volumes", icon: HardDrive },
	{ type: "Build Cache", title: "Build Cache", icon: Database },
];

const SortableHeader = ({
	column,
	title,
}: {
	column: {
		getIsSorted: () => false | "asc" | "desc";
		toggleSorting: (asc: boolean) => void;
	};
	title: string;
}) => (
	<Button
		variant="ghost"
		className="-ml-3 h-8"
		onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
	>
		{title}
		<ArrowUpDown className="ml-2 size-4" />
	</Button>
);

const StatCard = ({
	title,
	item,
	isLoading,
	scanning,
}: {
	icon: LucideIcon;
	title: string;
	item?: DiskUsageItem;
	isLoading: boolean;
	scanning: boolean;
}) => (
	<Stat
		label={title}
		badge={isLoading ? undefined : <ScanStatus scanning={scanning} />}
		value={
			isLoading ? <Skeleton className="my-1 h-6 w-20" /> : (item?.size ?? "-")
		}
		caption={
			isLoading
				? undefined
				: `${item?.totalCount ?? 0} total · ${item?.active ?? 0} active · ${item?.reclaimable ?? "-"} reclaimable`
		}
	/>
);

export const ShowDiskUsage = ({ serverId }: Props) => {
	const utils = api.useUtils();
	const [sorting, setSorting] = useState<SortingState>([
		{ id: "Size", desc: true },
	]);
	const [globalFilter, setGlobalFilter] = useState("");
	const [pagination, setPagination] = useState<PaginationState>({
		pageIndex: 0,
		pageSize: 10,
	});

	const diskUsageQuery = api.dockerDiskUsage.getDiskUsage.useQuery(
		{ serverId },
		{ refetchInterval: pollWhileScanning },
	);
	const buildCacheQuery = api.dockerDiskUsage.getBuildCache.useQuery(
		{ serverId },
		{ refetchInterval: pollWhileScanning },
	);
	const diskUsage = diskUsageQuery.data?.data;
	const buildCache = buildCacheQuery.data?.data;
	const isLoadingDiskUsage = awaitingFirstScan(diskUsageQuery);
	const isLoadingBuildCache = awaitingFirstScan(buildCacheQuery);
	const { mutateAsync: pruneBuildCache, isPending: isPruning } =
		api.dockerDiskUsage.pruneBuildCache.useMutation();

	const usageByType = useMemo(
		() => new Map((diskUsage ?? []).map((item) => [item.type, item])),
		[diskUsage],
	);

	const rows = useMemo<BuildCacheRow[]>(
		() =>
			(buildCache ?? []).map((entry) => ({
				...entry,
				key: entry.id,
			})),
		[buildCache],
	);

	const filteredData = useMemo(() => {
		if (!globalFilter.trim()) {
			return rows;
		}
		const query = globalFilter.toLowerCase();
		return rows.filter(
			(entry) =>
				entry.id.toLowerCase().includes(query) ||
				entry.description.toLowerCase().includes(query) ||
				entry.type.toLowerCase().includes(query),
		);
	}, [rows, globalFilter]);

	const handlePrune = async () => {
		try {
			await pruneBuildCache({ serverId });
			toast.success("Build cache pruned");
			await Promise.all([
				utils.dockerDiskUsage.getBuildCache.invalidate(),
				utils.dockerDiskUsage.getDiskUsage.invalidate(),
			]);
		} catch (error) {
			toast.error("Error pruning build cache", {
				description: error instanceof Error ? error.message : "Unknown error",
			});
		}
	};

	const columns = useMemo<ColumnDef<BuildCacheRow>[]>(
		() => [
			{
				accessorKey: "id",
				header: ({ column }) => (
					<SortableHeader column={column} title="Cache ID" />
				),
				cell: ({ row }) => (
					<span className="font-mono text-xs text-muted-foreground">
						{row.original.id.slice(0, 16)}
					</span>
				),
			},
			{
				accessorKey: "type",
				header: ({ column }) => <SortableHeader column={column} title="Type" />,
				cell: ({ row }) => <Badge variant="outline">{row.original.type}</Badge>,
			},
			{
				accessorKey: "description",
				header: "Description",
				enableSorting: false,
				cell: ({ row }) => (
					<div
						className="max-w-[360px] truncate text-xs text-muted-foreground"
						title={row.original.description}
					>
						{row.original.description || "-"}
					</div>
				),
			},
			{
				id: "Size",
				accessorFn: (entry) => entry.sizeBytes,
				header: ({ column }) => <SortableHeader column={column} title="Size" />,
				cell: ({ row }) => (
					<span className="text-muted-foreground">{row.original.size}</span>
				),
			},
			{
				id: "created",
				accessorKey: "createdSince",
				header: "Created",
				enableSorting: false,
				cell: ({ row }) => (
					<span className="text-xs text-muted-foreground whitespace-nowrap">
						{row.original.createdSince}
					</span>
				),
			},
			{
				id: "lastUsed",
				accessorKey: "lastUsedSince",
				header: "Last Used",
				enableSorting: false,
				cell: ({ row }) => (
					<span className="text-xs text-muted-foreground whitespace-nowrap">
						{row.original.lastUsedSince}
					</span>
				),
			},
			{
				accessorKey: "usageCount",
				header: ({ column }) => (
					<SortableHeader column={column} title="Usage" />
				),
				cell: ({ row }) => (
					<span className="text-muted-foreground">
						{row.original.usageCount}
					</span>
				),
			},
			{
				id: "flags",
				enableSorting: false,
				header: "Flags",
				cell: ({ row }) => (
					<div className="flex gap-1">
						{row.original.inUse && <Badge variant="blue">In use</Badge>}
						{row.original.shared && <Badge variant="outline">Shared</Badge>}
					</div>
				),
			},
		],
		[],
	);

	const table = useReactTable({
		data: filteredData,
		columns,
		getRowId: (row) => row.key,
		state: {
			sorting,
			pagination,
		},
		onSortingChange: setSorting,
		onPaginationChange: setPagination,
		getCoreRowModel: getCoreRowModel(),
		getSortedRowModel: getSortedRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
	});

	return (
		<div className="flex w-full flex-col gap-4">
			<StatStrip>
				{STAT_CARDS.map((stat) => (
					<StatCard
						key={stat.type}
						icon={stat.icon}
						title={stat.title}
						item={usageByType.get(stat.type)}
						isLoading={isLoadingDiskUsage}
						scanning={!!diskUsageQuery.data?.scanning}
					/>
				))}
			</StatStrip>
			<section className="flex w-full flex-col gap-4">
				<SectionHeader
					title="Build cache"
					description="Cache layers kept by the Docker builder on the selected server."
					actions={
						<DialogAction
							title="Prune build cache"
							description="This will remove all build cache entries that are not currently in use. This action cannot be undone."
							onClick={handlePrune}
							disabled={isPruning}
						>
							<Button variant="outline" size="sm" disabled={isPruning}>
								<Trash2 className="size-4 mr-1" />
								Prune build cache
							</Button>
						</DialogAction>
					}
				/>
				{isLoadingBuildCache ? (
					<ListSkeleton rowHeight={53} columns={5} />
				) : !buildCache?.length ? (
					<EmptyState
						icon={Database}
						title="No build cache found"
						description={
							'Layers cached by "docker build" on this server will appear here.'
						}
					/>
				) : (
					<>
						<div className="flex flex-wrap items-center gap-2">
							<Input
								placeholder="Search by id, type or description..."
								value={globalFilter}
								onChange={(e) => setGlobalFilter(e.target.value)}
								className="min-w-48 max-w-xs flex-1"
							/>
						</div>
						<div className="overflow-hidden rounded-lg border border-border">
							<Table>
								<TableHeader>
									{table.getHeaderGroups().map((headerGroup) => (
										<TableRow key={headerGroup.id}>
											{headerGroup.headers.map((header) => (
												<TableHead key={header.id}>
													{header.isPlaceholder
														? null
														: flexRender(
																header.column.columnDef.header,
																header.getContext(),
															)}
												</TableHead>
											))}
										</TableRow>
									))}
								</TableHeader>
								<TableBody>
									{table.getRowModel().rows?.length ? (
										table.getRowModel().rows.map((row) => (
											<TableRow key={row.id}>
												{row.getVisibleCells().map((cell) => (
													<TableCell key={cell.id}>
														{flexRender(
															cell.column.columnDef.cell,
															cell.getContext(),
														)}
													</TableCell>
												))}
											</TableRow>
										))
									) : (
										<TableRow>
											<TableCell
												colSpan={columns.length}
												className="h-24 text-center text-muted-foreground"
											>
												No build cache entries match your filters.
											</TableCell>
										</TableRow>
									)}
								</TableBody>
							</Table>
						</div>
						{table.getPageCount() > 1 && (
							<div className="flex flex-wrap items-center justify-between gap-4">
								<span className="text-sm text-muted-foreground tabular-nums">
									Page {table.getState().pagination.pageIndex + 1} of{" "}
									{table.getPageCount()}
								</span>
								<div className="flex gap-2">
									<Button
										variant="outline"
										size="sm"
										onClick={() => table.previousPage()}
										disabled={!table.getCanPreviousPage()}
									>
										Previous
									</Button>
									<Button
										variant="outline"
										size="sm"
										onClick={() => table.nextPage()}
										disabled={!table.getCanNextPage()}
									>
										Next
									</Button>
								</div>
							</div>
						)}
					</>
				)}
			</section>
		</div>
	);
};
