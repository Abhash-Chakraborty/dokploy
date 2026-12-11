import {
	type ColumnFiltersState,
	flexRender,
	getCoreRowModel,
	getFilteredRowModel,
	getPaginationRowModel,
	getSortedRowModel,
	type SortingState,
	useReactTable,
	type VisibilityState,
} from "@tanstack/react-table";
import { ChevronDown, Container as ContainerIcon } from "lucide-react";
import * as React from "react";
import {
	Stat,
	StatStrip,
	StatStripSkeleton,
} from "~/components/dashboard/analytics/observe-ui";
import { EmptyState, SectionHeader } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { api, type RouterOutputs } from "~/utils/api";
import { columns } from "./columns";
export type Container = NonNullable<
	RouterOutputs["docker"]["getContainers"]
>[0];

interface Props {
	serverId?: string;
}

export const ShowContainers = ({ serverId }: Props) => {
	const { data, isPending } = api.docker.getContainers.useQuery({
		serverId,
	});

	const stateCount = React.useMemo(() => {
		const counts: Record<string, number> = {};
		for (const container of data ?? []) {
			const state = String(container.state ?? "").toLowerCase();
			counts[state] = (counts[state] ?? 0) + 1;
		}
		return counts;
	}, [data]);

	const [sorting, setSorting] = React.useState<SortingState>([]);
	const [columnFilters, setColumnFilters] = React.useState<ColumnFiltersState>(
		[],
	);
	const [columnVisibility, setColumnVisibility] =
		React.useState<VisibilityState>({});
	const [rowSelection, setRowSelection] = React.useState({});

	const table = useReactTable({
		data: data ?? [],
		columns,
		onSortingChange: setSorting,
		onColumnFiltersChange: setColumnFilters,
		getCoreRowModel: getCoreRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
		getSortedRowModel: getSortedRowModel(),
		getFilteredRowModel: getFilteredRowModel(),
		onColumnVisibilityChange: setColumnVisibility,
		onRowSelectionChange: setRowSelection,
		state: {
			sorting,
			columnFilters,
			columnVisibility,
			rowSelection,
		},
	});

	return (
		<section className="flex w-full flex-col gap-4">
			<SectionHeader
				title="Containers"
				description="Containers running on the selected server."
			/>
			{isPending ? (
				<StatStripSkeleton />
			) : data && data.length > 0 ? (
				<StatStrip>
					<Stat label="Containers" value={data.length} />
					<Stat label="Running" value={stateCount.running ?? 0} />
					<Stat label="Exited" value={stateCount.exited ?? 0} />
					<Stat
						label="Other"
						value={
							data.length - (stateCount.running ?? 0) - (stateCount.exited ?? 0)
						}
						caption="Created, paused or restarting"
					/>
				</StatStrip>
			) : null}
			<div className="flex items-center gap-2 max-sm:flex-wrap">
				<Input
					placeholder="Filter by name"
					aria-label="Filter containers by name"
					value={(table.getColumn("name")?.getFilterValue() as string) ?? ""}
					onChange={(event) =>
						table.getColumn("name")?.setFilterValue(event.target.value)
					}
					className="md:max-w-xs"
				/>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="outline" className="max-sm:w-full">
							Columns <ChevronDown className="size-4" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="start">
						{table
							.getAllColumns()
							.filter((column) => column.getCanHide())
							.map((column) => {
								return (
									<DropdownMenuCheckboxItem
										key={column.id}
										className="capitalize"
										checked={column.getIsVisible()}
										onCheckedChange={(value) =>
											column.toggleVisibility(!!value)
										}
									>
										{column.id}
									</DropdownMenuCheckboxItem>
								);
							})}
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			{isPending ? (
				<ListSkeleton rowHeight={53} columns={5} />
			) : data?.length === 0 ? (
				<EmptyState
					icon={ContainerIcon}
					title="No containers"
					description="Containers started on this server will appear here."
				/>
			) : (
				<div className="overflow-hidden rounded-lg border border-border">
					<Table>
						<TableHeader>
							{table.getHeaderGroups().map((headerGroup) => (
								<TableRow key={headerGroup.id}>
									{headerGroup.headers.map((header) => {
										return (
											<TableHead key={header.id}>
												{header.isPlaceholder
													? null
													: flexRender(
															header.column.columnDef.header,
															header.getContext(),
														)}
											</TableHead>
										);
									})}
								</TableRow>
							))}
						</TableHeader>
						<TableBody>
							{table?.getRowModel()?.rows?.length ? (
								table.getRowModel().rows.map((row) => (
									<TableRow
										key={row.id}
										data-state={row.getIsSelected() && "selected"}
									>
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
										No containers match the filter.
									</TableCell>
								</TableRow>
							)}
						</TableBody>
					</Table>
				</div>
			)}
			{data && data?.length > 0 && table.getPageCount() > 1 && (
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
		</section>
	);
};
