import {
	type ColumnFiltersState,
	flexRender,
	getCoreRowModel,
	getFilteredRowModel,
	getSortedRowModel,
	type PaginationState,
	type SortingState,
	useReactTable,
	type VisibilityState,
} from "@tanstack/react-table";
import copy from "copy-to-clipboard";
import {
	CheckCircle2Icon,
	ChevronDown,
	Copy,
	Download,
	Globe,
	InfoIcon,
	Server,
	TrendingUpIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import { ScrollArea } from "~/components/ui/scroll-area";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "~/components/ui/sheet";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { api } from "~/utils/api";
import { useDebounce } from "~/utils/hooks/use-debounce";
import { useRefreshInterval } from "~/utils/hooks/use-platform-defaults";
import { columns, getStatusColor } from "./columns";
import type { LogEntry } from "./show-requests";
import { DataTableFacetedFilter } from "./status-request-filter";

export const priorities = [
	{
		label: "100 - 199",
		value: "info",
		icon: InfoIcon,
	},
	{
		label: "200 - 299",
		value: "success",
		icon: CheckCircle2Icon,
	},
	{
		label: "300 - 399",
		value: "redirect",
		icon: TrendingUpIcon,
	},
	{
		label: "400 - 499",
		value: "client",
		icon: Globe,
	},
	{
		label: "500 - 599",
		value: "server",
		icon: Server,
	},
];

type Status = "info" | "success" | "redirect" | "client" | "server";

export interface RequestsTableProps {
	serverId: string | null;
	range: { start: string; end: string };
}

export const RequestsTable = ({ serverId, range }: RequestsTableProps) => {
	const refreshMs = useRefreshInterval("logsSeconds");
	const [statusFilter, setStatusFilter] = useState<string[]>([]);
	const [search, setSearch] = useState("");
	const host = useDebounce(search.trim(), 400);
	const [selectedRow, setSelectedRow] = useState<LogEntry>();
	const [sorting, setSorting] = useState<SortingState>([]);
	const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
	const [rowSelection, setRowSelection] = useState({});
	const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
	const [pagination, setPagination] = useState<PaginationState>({
		pageIndex: 0,
		pageSize: 10,
	});

	const {
		data: statsLogs,
		isLoading,
		isError,
		error,
	} = api.accessLog.rows.useQuery(
		{
			serverId,
			...range,
			sort: sorting[0] as
				| { id: "time" | "RequestPath"; desc: boolean }
				| undefined,
			pageIndex: pagination.pageIndex,
			pageSize: pagination.pageSize,
			host: host || undefined,
			status: statusFilter as Status[],
		},
		{
			refetchInterval: refreshMs,
			placeholderData: (previous) => previous,
		},
	);

	const toFirstPage = () =>
		setPagination((current) => ({ ...current, pageIndex: 0 }));

	const pageCount = useMemo(() => {
		if (statsLogs?.totalCount) {
			return Math.ceil(statsLogs.totalCount / pagination.pageSize);
		}
		return -1;
	}, [statsLogs?.totalCount, pagination.pageSize]);

	const table = useReactTable({
		data: statsLogs?.data ?? [],
		columns,
		onPaginationChange: setPagination,
		onSortingChange: setSorting,
		pageCount: pageCount,
		onColumnFiltersChange: setColumnFilters,
		getCoreRowModel: getCoreRowModel(),
		getSortedRowModel: getSortedRowModel(),
		getFilteredRowModel: getFilteredRowModel(),
		onColumnVisibilityChange: setColumnVisibility,
		onRowSelectionChange: setRowSelection,
		manualPagination: true,
		state: {
			pagination,
			sorting,
			columnFilters,
			columnVisibility,
			rowSelection,
		},
	});

	const formatValue = (key: string, value: any) => {
		if (typeof value === "object" && value !== null) {
			return JSON.stringify(value, null, 2);
		}
		if (key === "Duration" || key === "OriginDuration" || key === "Overhead") {
			const nanos = Number(value);
			const ms = nanos / 1000000;
			if (ms < 1) {
				return `${(nanos / 1000).toFixed(2)} µs`;
			}
			if (ms < 1000) {
				return `${ms.toFixed(2)} ms`;
			}
			return `${(ms / 1000).toFixed(2)} s`;
		}
		if (key === "level") {
			return <Badge variant="secondary">{value}</Badge>;
		}
		if (key === "RequestMethod") {
			return <Badge variant="outline">{value}</Badge>;
		}
		if (key === "DownstreamStatus" || key === "OriginStatus") {
			const num = Number(value);
			if (num === 0) {
				return <Badge variant="secondary">N/A</Badge>;
			}
			return <Badge variant={getStatusColor(num)}>{value}</Badge>;
		}
		return value;
	};

	return (
		<>
			<div className="flex w-full flex-col gap-6">
				<div className="grid w-full gap-4">
					<div className="flex w-full flex-col gap-4 overflow-auto">
						<div className="flex items-center gap-2 max-sm:flex-wrap">
							<Input
								placeholder="Filter by hostname..."
								value={search}
								onChange={(event) => {
									setSearch(event.target.value);
									toFirstPage();
								}}
								className="md:max-w-sm"
							/>
							<DataTableFacetedFilter
								value={statusFilter}
								setValue={(next) => {
									setStatusFilter(next);
									toFirstPage();
								}}
								title="Status"
								options={priorities}
							/>
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button
										variant="outline"
										className="sm:ml-auto max-sm:w-full"
									>
										Columns <ChevronDown className="ml-2 h-4 w-4" />
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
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
									{table.getRowModel().rows?.length ? (
										table.getRowModel().rows.map((row) => (
											<TableRow
												key={row.id}
												className="cursor-pointer"
												onClick={() => {
													setSelectedRow(row.original);
												}}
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
												className={isLoading ? "px-2 py-0" : "h-24 text-center"}
											>
												{isLoading ? (
													<ListSkeleton rowHeight={49} columns={5} />
												) : isError ? (
													<div className="flex w-full items-center justify-center py-6">
														<AlertBlock type="error" className="w-full">
															{error?.message}
														</AlertBlock>
													</div>
												) : (
													<div className="flex h-32 w-full items-center justify-center text-muted-foreground">
														No requests in this range.
													</div>
												)}
											</TableCell>
										</TableRow>
									)}
								</TableBody>
							</Table>
						</div>
						<div className="flex flex-wrap items-center justify-between gap-2">
							{statsLogs?.totalCount ? (
								<span className="text-sm text-muted-foreground tabular-nums">
									Showing{" "}
									{Math.min(
										pagination.pageIndex * pagination.pageSize + 1,
										statsLogs.totalCount,
									)}{" "}
									to{" "}
									{Math.min(
										(pagination.pageIndex + 1) * pagination.pageSize,
										statsLogs.totalCount,
									)}{" "}
									of{" "}
									{statsLogs.capped
										? `the newest ${statsLogs.totalCount.toLocaleString()}`
										: statsLogs.totalCount.toLocaleString()}{" "}
									requests
								</span>
							) : (
								<span />
							)}
							<div className="flex flex-wrap gap-2">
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
					</div>
				</div>
			</div>
			<Sheet
				open={!!selectedRow}
				onOpenChange={(_open) => setSelectedRow(undefined)}
			>
				<SheetContent className="w-full sm:max-w-[740px]! flex flex-col">
					<SheetHeader>
						<SheetTitle>Request log</SheetTitle>
						<SheetDescription>
							Details of the request log entry.
						</SheetDescription>
					</SheetHeader>
					<ScrollArea className="grow min-h-0">
						<div className="mx-6 overflow-hidden rounded-lg border border-border">
							<Table>
								<TableBody>
									{Object.entries(selectedRow || {}).map(([key, value]) => (
										<TableRow key={key}>
											<TableCell className="font-medium">{key}</TableCell>
											<TableCell className="truncate wrap-break-word break-before-all whitespace-pre-wrap">
												{key === "RequestAddr" ? (
													<div className="flex items-center gap-2 rounded bg-muted p-1">
														<span>{value}</span>
														<button
															type="button"
															aria-label="Copy address"
															onClick={() => {
																copy(value);
																toast.success("Copied to clipboard");
															}}
															className="text-muted-foreground hover:text-foreground"
														>
															<Copy className="size-4" />
														</button>
													</div>
												) : (
													formatValue(key, value)
												)}
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						</div>
					</ScrollArea>
					<SheetFooter className="border-t">
						<Button
							variant="outline"
							className="w-full gap-2"
							onClick={() => {
								const logs = JSON.stringify(selectedRow, null, 2);
								const element = document.createElement("a");
								element.setAttribute(
									"href",
									`data:text/plain;charset=utf-8,${encodeURIComponent(logs)}`,
								);
								element.setAttribute("download", "logs.json");

								element.style.display = "none";
								document.body.appendChild(element);

								element.click();

								document.body.removeChild(element);
							}}
						>
							<Download className="h-4 w-4" />
							Download as JSON
						</Button>
					</SheetFooter>
				</SheetContent>
			</Sheet>
		</>
	);
};
