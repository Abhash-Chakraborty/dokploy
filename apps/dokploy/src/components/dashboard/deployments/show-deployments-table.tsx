"use client";

import { Link, linkOptions } from "@tanstack/react-router";
import {
	type ColumnFiltersState,
	flexRender,
	getCoreRowModel,
	getFilteredRowModel,
	getPaginationRowModel,
	getSortedRowModel,
	type PaginationState,
	type SortingState,
	useReactTable,
} from "@tanstack/react-table";
import type { inferRouterOutputs } from "@trpc/server";
import {
	ChevronLeft,
	ChevronRight,
	CircuitBoard,
	GlobeIcon,
	Rocket,
	SearchX,
	Server,
	X,
} from "lucide-react";
import { createContext, useContext, useMemo, useState } from "react";
import type { AppRouter } from "@/server/api/root";
import {
	DeploymentThumb,
	useDeploymentPreviews,
} from "~/components/abhash/previews/deployment-previews";
import type { PreviewRow } from "~/components/abhash/previews/format";
import { EmptyState } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { useRefreshInterval } from "~/utils/hooks/use-platform-defaults";
import { type SortableColumn, SortHeader, StatusLabel } from "./status-label";

type DeploymentRow =
	inferRouterOutputs<AppRouter>["deployment"]["allCentralized"][number];

// Narrow columns go first on small screens so a row never scrolls sideways.
const columnVisibility: Record<string, string> = {
	projectName: "hidden lg:table-cell",
	environmentName: "hidden lg:table-cell",
	serverName: "hidden md:table-cell",
	title: "hidden xl:table-cell",
	createdAt: "hidden sm:table-cell text-right",
};

// Compose stacks and apps without a domain never get a capture; a "no preview"
// tile on each of their rows says nothing. Failed captures still show.
const PreviewRowsContext = createContext<Map<string, PreviewRow>>(new Map());

function ServiceThumb({ deploymentId }: { deploymentId: string }) {
	const rows = useContext(PreviewRowsContext);
	return <DeploymentThumb deploymentId={deploymentId} rows={rows} />;
}

function getServiceInfo(d: DeploymentRow) {
	const app = d.application;
	const comp = d.compose;
	if (app?.environment?.project && app.environment) {
		return {
			type: "Application" as const,
			name: app.name,
			icon: app.icon,
			projectId: app.environment.project.projectId,
			environmentId: app.environment.environmentId,
			projectName: app.environment.project.name,
			environmentName: app.environment.name,
			serviceId: app.applicationId,
			link: linkOptions({
				to: "/dashboard/project/$projectId/environment/$environmentId/services/application/$applicationId",
				params: {
					projectId: app.environment.project.projectId,
					environmentId: app.environment.environmentId,
					applicationId: app.applicationId,
				},
				search: { tab: "deployments" },
			}),
		};
	}
	if (comp?.environment?.project && comp.environment) {
		return {
			type: "Compose" as const,
			name: comp.name,
			icon: comp.icon,
			projectId: comp.environment.project.projectId,
			environmentId: comp.environment.environmentId,
			projectName: comp.environment.project.name,
			environmentName: comp.environment.name,
			serviceId: comp.composeId,
			link: linkOptions({
				to: "/dashboard/project/$projectId/environment/$environmentId/services/compose/$composeId",
				params: {
					projectId: comp.environment.project.projectId,
					environmentId: comp.environment.environmentId,
					composeId: comp.composeId,
				},
				search: { tab: "deployments" },
			}),
		};
	}
	return null;
}

export interface DeploymentFilterState {
	globalFilter: string;
	setGlobalFilter: (v: string) => void;
	statusFilter: string;
	setStatusFilter: (v: string) => void;
	typeFilter: string;
	setTypeFilter: (v: string) => void;
	/** Only deployments created in the last N hours; null or omitted for all. */
	windowHours?: number | null;
	setWindowHours?: (v: number | null) => void;
}

/**
 * Compact filter toolbar for the deployments table. Exported so the page can
 * render it inline with the tabs row (the right side of the tabs row is
 * otherwise empty) instead of stacking it on its own line.
 */
export function DeploymentFilters({
	globalFilter,
	setGlobalFilter,
	statusFilter,
	setStatusFilter,
	typeFilter,
	setTypeFilter,
	windowHours,
	setWindowHours,
}: DeploymentFilterState) {
	return (
		<div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
			{windowHours && setWindowHours && (
				<Button
					variant="secondary"
					size="sm"
					className="shrink-0"
					onClick={() => setWindowHours(null)}
					aria-label={`Show all time, not just the last ${windowHours} hours`}
				>
					Last {windowHours} hours
					<X className="size-3.5" />
				</Button>
			)}
			<Input
				placeholder="Search deployments"
				aria-label="Search deployments"
				value={globalFilter}
				onChange={(e) => setGlobalFilter(e.target.value)}
				className="w-full sm:w-[240px]"
			/>
			<Select value={statusFilter} onValueChange={setStatusFilter}>
				<SelectTrigger className="w-[130px]" aria-label="Status">
					<SelectValue placeholder="Status" />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="all">All statuses</SelectItem>
					<SelectItem value="running">Running</SelectItem>
					<SelectItem value="done">Done</SelectItem>
					<SelectItem value="error">Error</SelectItem>
					<SelectItem value="cancelled">Cancelled</SelectItem>
				</SelectContent>
			</Select>
			<Select value={typeFilter} onValueChange={setTypeFilter}>
				<SelectTrigger className="w-[130px]" aria-label="Type">
					<SelectValue placeholder="Type" />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="all">All types</SelectItem>
					<SelectItem value="application">Application</SelectItem>
					<SelectItem value="compose">Compose</SelectItem>
				</SelectContent>
			</Select>
		</div>
	);
}

interface ShowDeploymentsTableProps {
	/** Controlled filter state (lifted to the page so the toolbar can sit in
	 * the tabs row). Falls back to internal state when omitted. */
	filters?: DeploymentFilterState;
}

export function ShowDeploymentsTable({
	filters,
}: ShowDeploymentsTableProps = {}) {
	const refreshMs = useRefreshInterval("listsSeconds");
	const [sorting, setSorting] = useState<SortingState>([
		{ id: "createdAt", desc: true },
	]);
	const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
	const [internalGlobalFilter, setInternalGlobalFilter] = useState("");
	const [internalStatusFilter, setInternalStatusFilter] =
		useState<string>("all");
	const [internalTypeFilter, setInternalTypeFilter] = useState<string>("all");

	// Use the lifted filter state when provided, otherwise fall back to internal
	// state so the component stays usable standalone.
	const globalFilter = filters?.globalFilter ?? internalGlobalFilter;
	const setGlobalFilter = filters?.setGlobalFilter ?? setInternalGlobalFilter;
	const statusFilter = filters?.statusFilter ?? internalStatusFilter;
	const typeFilter = filters?.typeFilter ?? internalTypeFilter;
	const windowHours = filters?.windowHours ?? null;
	const [pagination, setPagination] = useState<PaginationState>({
		pageIndex: 0,
		pageSize: 50,
	});

	const { data: deploymentsList, isLoading } =
		api.deployment.allCentralized.useQuery(undefined, {
			refetchInterval: refreshMs,
		});

	const filteredData = useMemo(() => {
		if (!deploymentsList) return [];
		let list = deploymentsList;
		if (windowHours) {
			const since = Date.now() - windowHours * 3_600_000;
			list = list.filter((d) => new Date(d.createdAt).getTime() >= since);
		}
		if (statusFilter !== "all") {
			list = list.filter((d) => d.status === statusFilter);
		}
		if (typeFilter === "application") {
			list = list.filter((d) => d.applicationId != null);
		} else if (typeFilter === "compose") {
			list = list.filter((d) => d.composeId != null);
		}
		if (globalFilter.trim()) {
			const q = globalFilter.toLowerCase();
			list = list.filter((d) => {
				const info = getServiceInfo(d);
				const serverName =
					d.server?.name ??
					d.application?.server?.name ??
					d.compose?.server?.name ??
					"";
				const buildServerName =
					d.buildServer?.name ?? d.application?.buildServer?.name ?? "";
				if (!info) return false;
				return (
					info.name.toLowerCase().includes(q) ||
					info.projectName.toLowerCase().includes(q) ||
					info.environmentName.toLowerCase().includes(q) ||
					(d.title?.toLowerCase().includes(q) ?? false) ||
					serverName.toLowerCase().includes(q) ||
					buildServerName.toLowerCase().includes(q)
				);
			});
		}
		return list;
	}, [deploymentsList, statusFilter, typeFilter, globalFilter, windowHours]);

	const columns = useMemo(
		() => [
			{
				id: "serviceName",
				accessorFn: (row: DeploymentRow) => getServiceInfo(row)?.name ?? "",
				header: ({ column }: { column: SortableColumn }) => (
					<SortHeader column={column} label="Service" />
				),
				cell: ({ row }: { row: { original: DeploymentRow } }) => {
					const info = getServiceInfo(row.original);
					if (!info) return <span className="text-muted-foreground">—</span>;
					return (
						<div className="flex min-w-0 items-center gap-3">
							<ServiceThumb deploymentId={row.original.deploymentId} />
							{info.icon ? (
								<img
									src={info.icon}
									alt=""
									className="size-4 shrink-0 object-contain"
								/>
							) : info.type === "Application" ? (
								<GlobeIcon className="size-4 shrink-0 text-muted-foreground" />
							) : (
								<CircuitBoard className="size-4 shrink-0 text-muted-foreground" />
							)}
							<div className="flex min-w-0 flex-col">
								<span className="truncate font-medium">{info.name}</span>
								<span className="truncate text-xs text-muted-foreground">
									{info.type}
									<span className="lg:hidden">
										{" "}
										· {info.projectName} / {info.environmentName}
									</span>
								</span>
							</div>
						</div>
					);
				},
			},
			{
				id: "projectName",
				accessorFn: (row: DeploymentRow) =>
					getServiceInfo(row)?.projectName ?? "",
				header: ({ column }: { column: SortableColumn }) => (
					<SortHeader column={column} label="Project" />
				),
				cell: ({ row }: { row: { original: DeploymentRow } }) => {
					const info = getServiceInfo(row.original);
					return (
						<span className="text-muted-foreground">
							{info?.projectName ?? "—"}
						</span>
					);
				},
			},
			{
				id: "environmentName",
				accessorFn: (row: DeploymentRow) =>
					getServiceInfo(row)?.environmentName ?? "",
				header: ({ column }: { column: SortableColumn }) => (
					<SortHeader column={column} label="Environment" />
				),
				cell: ({ row }: { row: { original: DeploymentRow } }) => {
					const info = getServiceInfo(row.original);
					return (
						<span className="text-muted-foreground">
							{info?.environmentName ?? "—"}
						</span>
					);
				},
			},
			{
				id: "serverName",
				accessorFn: (row: DeploymentRow) =>
					row.server?.name ??
					row.application?.server?.name ??
					row.compose?.server?.name ??
					"",
				header: ({ column }: { column: SortableColumn }) => (
					<SortHeader column={column} label="Server" />
				),
				cell: ({ row }: { row: { original: DeploymentRow } }) => {
					const d = row.original;
					// Fall back to "Dokploy" so the column is never empty for
					// deployments that run on the same server as Dokploy.
					const serverName =
						d.server?.name ??
						d.application?.server?.name ??
						d.compose?.server?.name ??
						"Dokploy";
					const serverType =
						d.server?.serverType ??
						d.application?.server?.serverType ??
						d.compose?.server?.serverType ??
						null;
					const buildServerName =
						d.buildServer?.name ?? d.application?.buildServer?.name ?? null;
					const buildServerType =
						d.buildServer?.serverType ??
						d.application?.buildServer?.serverType ??
						null;
					const showBuild =
						buildServerName != null && buildServerName !== serverName;
					if (!serverName && !showBuild) {
						return <span className="text-muted-foreground">—</span>;
					}
					return (
						<div className="flex flex-col gap-0.5">
							{serverName && (
								<div className="flex flex-wrap items-center gap-1.5">
									<Server className="size-3.5 text-muted-foreground shrink-0" />
									<span className="truncate">{serverName}</span>
									{serverType && (
										<Badge
											variant="outline"
											className="text-[10px] font-normal"
										>
											{serverType}
										</Badge>
									)}
								</div>
							)}
							{showBuild && buildServerName && (
								<div className="flex items-center gap-1.5 text-muted-foreground flex-wrap">
									<span className="text-[10px]">Build:</span>
									<span className="truncate text-xs">{buildServerName}</span>
									{buildServerType && (
										<Badge
											variant="outline"
											className="text-[10px] font-normal"
										>
											{buildServerType}
										</Badge>
									)}
								</div>
							)}
						</div>
					);
				},
			},
			{
				accessorKey: "title",
				header: ({ column }: { column: SortableColumn }) => (
					<SortHeader column={column} label="Title" />
				),
				cell: ({ row }: { row: { original: DeploymentRow } }) => (
					<span className="block max-w-[240px] truncate">
						{row.original.title || "—"}
					</span>
				),
			},
			{
				accessorKey: "status",
				header: ({ column }: { column: SortableColumn }) => (
					<SortHeader column={column} label="Status" />
				),
				cell: ({ row }: { row: { original: DeploymentRow } }) => {
					return <StatusLabel status={row.original.status ?? "running"} />;
				},
			},
			{
				accessorKey: "createdAt",
				header: ({ column }: { column: SortableColumn }) => (
					<SortHeader column={column} label="Created" align="right" />
				),
				cell: ({ row }: { row: { original: DeploymentRow } }) => (
					<span className="whitespace-nowrap text-muted-foreground tabular-nums">
						{row.original.createdAt
							? new Date(row.original.createdAt).toLocaleString()
							: "—"}
					</span>
				),
			},
			{
				header: "",
				id: "actions",
				enableSorting: false,
				cell: ({ row }: { row: { original: DeploymentRow } }) => {
					const info = getServiceInfo(row.original);
					if (!info) return null;
					return (
						<Button variant="ghost" size="sm" asChild>
							<Link {...info.link}>Open</Link>
						</Button>
					);
				},
			},
		],
		[],
	);

	const table = useReactTable({
		data: filteredData,
		columns,
		state: {
			sorting,
			columnFilters,
			globalFilter,
			pagination,
		},
		onSortingChange: setSorting,
		onColumnFiltersChange: setColumnFilters,
		onGlobalFilterChange: setGlobalFilter,
		onPaginationChange: setPagination,
		getCoreRowModel: getCoreRowModel(),
		getSortedRowModel: getSortedRowModel(),
		getFilteredRowModel: getFilteredRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
	});

	const pageRows = table.getRowModel().rows.map((row) => row.original);
	const allPreviews = useDeploymentPreviews(pageRows);
	const previews = useMemo(
		() =>
			new Map(
				Array.from(allPreviews).filter(([, row]) => row.status !== "skipped"),
			),
		[allPreviews],
	);

	return (
		<div className="flex flex-col gap-3">
			{!filters && (
				<DeploymentFilters
					globalFilter={globalFilter}
					setGlobalFilter={setGlobalFilter}
					statusFilter={statusFilter}
					setStatusFilter={setInternalStatusFilter}
					typeFilter={typeFilter}
					setTypeFilter={setInternalTypeFilter}
				/>
			)}
			<div>
				{isLoading ? (
					<ListSkeleton rowHeight={57} columns={4} />
				) : filteredData.length === 0 ? (
					deploymentsList?.length ? (
						<EmptyState
							icon={SearchX}
							title="No deployments match"
							description="Try another search, or set status, type and time back to all."
						/>
					) : (
						<EmptyState
							icon={Rocket}
							title="No deployments yet"
							description="Application and compose deployments show up here once they start."
						/>
					)
				) : (
					<>
						<PreviewRowsContext.Provider value={previews}>
							<div className="overflow-x-auto">
								<Table>
									<TableHeader>
										{table.getHeaderGroups().map((headerGroup) => (
											<TableRow key={headerGroup.id}>
												{headerGroup.headers.map((header) => (
													<TableHead
														key={header.id}
														className={cn(
															"first:pl-0 last:pr-0",
															columnVisibility[header.column.id],
														)}
													>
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
										{table.getRowModel().rows?.length
											? table.getRowModel().rows.map((row) => (
													<TableRow key={row.id}>
														{row.getVisibleCells().map((cell) => (
															<TableCell
																key={cell.id}
																className={cn(
																	"first:pl-0 last:w-px last:pr-0",
																	columnVisibility[cell.column.id],
																)}
															>
																{flexRender(
																	cell.column.columnDef.cell,
																	cell.getContext(),
																)}
															</TableCell>
														))}
													</TableRow>
												))
											: null}
									</TableBody>
								</Table>
							</div>
						</PreviewRowsContext.Provider>
						<div className="flex flex-wrap items-center justify-between gap-3 pt-3">
							<div className="flex flex-wrap items-center gap-2">
								<span className="whitespace-nowrap text-[13px] text-muted-foreground">
									Rows per page
								</span>
								<Select
									value={String(pagination.pageSize)}
									onValueChange={(value) => {
										setPagination((p) => ({
											...p,
											pageSize: Number(value),
											pageIndex: 0,
										}));
									}}
								>
									<SelectTrigger
										className="w-[70px]"
										aria-label="Rows per page"
									>
										<SelectValue />
									</SelectTrigger>
									<SelectContent side="top">
										{[10, 25, 50, 100].map((size) => (
											<SelectItem key={size} value={String(size)}>
												{size}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<span className="whitespace-nowrap text-[13px] text-muted-foreground tabular-nums">
									{pagination.pageIndex * pagination.pageSize + 1}–
									{Math.min(
										(pagination.pageIndex + 1) * pagination.pageSize,
										filteredData.length,
									)}{" "}
									of {filteredData.length}
								</span>
							</div>
							<div className="flex items-center gap-2">
								<Button
									variant="outline"
									onClick={() => table.previousPage()}
									disabled={!table.getCanPreviousPage()}
								>
									<ChevronLeft className="size-4" />
									Previous
								</Button>
								<Button
									variant="outline"
									onClick={() => table.nextPage()}
									disabled={!table.getCanNextPage()}
								>
									Next
									<ChevronRight className="size-4" />
								</Button>
							</div>
						</div>
					</>
				)}
			</div>
		</div>
	);
}
