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
import {
	AlertTriangle,
	CheckCircle2,
	ChevronDown,
	ExternalLink,
	GlobeIcon,
	LayoutGrid,
	LayoutList,
	Loader2,
	PenBoxIcon,
	RefreshCw,
	Server,
	Trash2,
	XCircle,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DomainDnsChip } from "~/components/abhash/dns/domain-dns-chip";
import { useEdgeForwarded } from "~/components/abhash/edge/edge-forwarding-switch";
import { PublishedByNetbird } from "~/components/abhash/network/published-note";
import {
	RECORD_GRID,
	RecordGridSkeleton,
} from "~/components/dashboard/shared/service-skeletons";
import { DialogAction } from "~/components/shared/dialog-action";
import { EmptyState } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "~/components/ui/table";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { createColumns } from "./columns";
import { DnsHelperModal } from "./dns-helper-modal";
import { AddDomain } from "./handle-domain";
import { COMPOSE_REDEPLOY_TOAST, ComposeRedeployHint } from "./redeploy-hint";

export type ValidationState = {
	isLoading: boolean;
	isValid?: boolean;
	error?: string;
	resolvedIp?: string;
	message?: string;
	cdnProvider?: string;
	ipMismatch?: boolean;
};

export type ValidationStates = Record<string, ValidationState>;

interface Props {
	id: string;
	type: "application" | "compose";
}

export const ShowDomains = ({ id, type }: Props) => {
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canCreateDomain = permissions?.domain.create ?? false;
	const canDeleteDomain = permissions?.domain.delete ?? false;
	const { data: application } =
		type === "application"
			? api.application.one.useQuery(
					{
						applicationId: id,
					},
					{
						enabled: !!id,
					},
				)
			: api.compose.one.useQuery(
					{
						composeId: id,
					},
					{
						enabled: !!id,
					},
				);
	const [validationStates, setValidationStates] = useState<ValidationStates>(
		{},
	);
	const [viewMode, setViewMode] = useState<"grid" | "table">(() => {
		if (typeof window !== "undefined") {
			return (
				(localStorage.getItem("domains-view-mode") as "grid" | "table") ??
				"grid"
			);
		}
		return "grid";
	});
	const [sorting, setSorting] = useState<SortingState>([]);
	const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
	const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
	const [rowSelection, setRowSelection] = useState({});
	const { data: ip } = api.settings.getIp.useQuery();
	const viaMain = useEdgeForwarded(application?.serverId);

	const {
		data,
		refetch,
		isLoading: isLoadingDomains,
	} = type === "application"
		? api.domain.byApplicationId.useQuery(
				{
					applicationId: id,
				},
				{
					enabled: !!id,
				},
			)
		: api.domain.byComposeId.useQuery(
				{
					composeId: id,
				},
				{
					enabled: !!id,
				},
			);

	const { mutateAsync: validateDomain } =
		api.domain.validateDomain.useMutation();
	const { mutateAsync: deleteDomain, isPending: isRemoving } =
		api.domain.delete.useMutation();
	const { mutateAsync: toggleEnable, isPending: isToggling } =
		api.domain.toggleEnable.useMutation();

	const handleToggleEnable = async (domainId: string) => {
		try {
			const result = await toggleEnable({ domainId });
			refetch();
			toast.success(
				result.enabled ? "Domain enabled" : "Domain disabled",
				result.requiresRedeploy
					? { description: COMPOSE_REDEPLOY_TOAST }
					: undefined,
			);
		} catch {
			toast.error("Error updating the domain");
		}
	};

	const handleDeleteDomain = async (domainId: string) => {
		try {
			await deleteDomain({ domainId });
			refetch();
			toast.success(
				"Domain deleted successfully",
				type === "compose"
					? { description: COMPOSE_REDEPLOY_TOAST }
					: undefined,
			);
		} catch {
			toast.error("Error deleting domain");
		}
	};

	const handleValidateDomain = async (host: string) => {
		setValidationStates((prev) => ({
			...prev,
			[host]: { isLoading: true },
		}));

		try {
			const result = await validateDomain({
				domain: host,
				serverId: viaMain ? undefined : (application?.serverId ?? undefined),
			});

			setValidationStates((prev) => ({
				...prev,
				[host]: {
					isLoading: false,
					isValid: result.isValid,
					error: result.error,
					resolvedIp: result.resolvedIp,
					cdnProvider: result.cdnProvider,
					ipMismatch: result.ipMismatch,
					message: result.error && result.isValid ? result.error : undefined,
				},
			}));
		} catch (err) {
			const error = err as Error;
			setValidationStates((prev) => ({
				...prev,
				[host]: {
					isLoading: false,
					isValid: false,
					error: error.message || "Failed to validate domain",
				},
			}));
		}
	};

	const columns = createColumns({
		id,
		type,
		validationStates,
		handleValidateDomain,
		handleDeleteDomain,
		handleToggleEnable,
		isDeleting: isRemoving,
		isToggling,
		serverIp: viaMain
			? ip?.toString()
			: application?.server?.ipAddress?.toString() || ip?.toString(),
		canCreateDomain,
		canDeleteDomain,
	});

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
		<Card>
			<CardHeader>
				<CardTitle>Domains</CardTitle>
				<CardDescription>
					Hostnames that route to this{" "}
					{type === "compose" ? "compose service" : "application"}.
					{viaMain && " They reach it through the main server."}
				</CardDescription>
				{(type === "compose" || (data && data.length > 0)) && (
					<CardAction className="flex flex-wrap items-center gap-2">
						{type === "compose" && <ComposeRedeployHint />}
						{data && data?.length > 0 && (
							<>
								<Button
									variant="outline"
									size="icon"
									aria-label={
										viewMode === "grid" ? "Show as table" : "Show as cards"
									}
									onClick={() => {
										const next = viewMode === "grid" ? "table" : "grid";
										localStorage.setItem("domains-view-mode", next);
										setViewMode(next);
									}}
								>
									{viewMode === "grid" ? (
										<LayoutList className="size-4" />
									) : (
										<LayoutGrid className="size-4" />
									)}
								</Button>
								{canCreateDomain && (
									<AddDomain id={id} type={type}>
										<Button>
											<GlobeIcon className="size-4" /> Add domain
										</Button>
									</AddDomain>
								)}
							</>
						)}
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="@container flex w-full flex-col gap-4">
				<PublishedByNetbird serviceId={id} type={type} />
				{isLoadingDomains ? (
					viewMode === "table" ? (
						<ListSkeleton rowHeight={53} columns={5} />
					) : (
						<RecordGridSkeleton height={116} />
					)
				) : data?.length === 0 ? (
					<EmptyState
						icon={GlobeIcon}
						title="No domains yet"
						description="Add a domain to reach this service from the internet."
						action={
							canCreateDomain ? (
								<AddDomain id={id} type={type}>
									<Button size="sm">
										<GlobeIcon className="size-4" /> Add domain
									</Button>
								</AddDomain>
							) : undefined
						}
					/>
				) : viewMode === "table" ? (
					<div className="flex flex-col gap-4 w-full">
						<div className="flex items-center gap-2 max-sm:flex-wrap">
							<Input
								placeholder="Filter by host..."
								value={
									(table.getColumn("host")?.getFilterValue() as string) ?? ""
								}
								onChange={(event) =>
									table.getColumn("host")?.setFilterValue(event.target.value)
								}
								className="md:max-w-sm"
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
						<div className="rounded-md bg-muted/40">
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
												className="h-12 text-muted-foreground"
											>
												No domains match the filter.
											</TableCell>
										</TableRow>
									)}
								</TableBody>
							</Table>
						</div>
						{data && data?.length > 0 && (
							<div className="flex items-center">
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
						)}
					</div>
				) : (
					<div className={RECORD_GRID}>
						{data?.map((item) => {
							const validationState = validationStates[item.host];
							return (
								<Card
									key={item.domainId}
									variant="tile"
									className={cn(
										"relative w-full overflow-hidden",
										!item.enabled && "opacity-60",
									)}
								>
									<CardContent className="p-4">
										<div className="flex flex-col gap-3">
											<div className="flex items-start justify-between gap-3">
												<a
													className="flex min-w-0 items-center gap-2 text-sm font-medium break-all hover:underline"
													target="_blank"
													href={`${item.https ? "https" : "http"}://${item.host}${item.path}`}
													rel="noopener"
												>
													{item.host}
													<ExternalLink className="size-4 min-w-4" />
												</a>
												<div className="flex shrink-0 items-center gap-1">
													{!item.host.includes("sslip.io") && (
														<DnsHelperModal
															domain={{
																host: item.host,
																https: item.https,
																path: item.path || undefined,
															}}
															serverIp={
																application?.server?.ipAddress?.toString() ||
																ip?.toString()
															}
														/>
													)}
													{canCreateDomain && (
														<AddDomain
															id={id}
															type={type}
															domainId={item.domainId}
														>
															<Button
																variant="ghost"
																size="icon"
																aria-label={`Edit ${item.host}`}
															>
																<PenBoxIcon className="size-3.5" />
															</Button>
														</AddDomain>
													)}
													{canDeleteDomain && (
														<DialogAction
															title="Delete domain"
															description="Are you sure you want to delete this domain?"
															type="destructive"
															onClick={async () => {
																await handleDeleteDomain(item.domainId);
															}}
														>
															<Button
																variant="ghost"
																size="icon"
																className="hover:text-destructive"
																aria-label={`Delete ${item.host}`}
																isLoading={isRemoving}
															>
																<Trash2 className="size-4" />
															</Button>
														</DialogAction>
													)}
													{canCreateDomain && (
														<TooltipProvider>
															<Tooltip>
																<TooltipTrigger asChild>
																	<div className="flex shrink-0 items-center pl-1">
																		<Switch
																			checked={item.enabled}
																			onCheckedChange={() =>
																				handleToggleEnable(item.domainId)
																			}
																			disabled={isToggling}
																		/>
																	</div>
																</TooltipTrigger>
																<TooltipContent>
																	<p>
																		{item.enabled
																			? "Domain is active. Toggle to disable routing without deleting it."
																			: "Domain is disabled and not routed. Toggle to enable it again."}
																	</p>
																</TooltipContent>
															</Tooltip>
														</TooltipProvider>
													)}
												</div>
											</div>
											<div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted-foreground">
												{item.serviceName && (
													<span className="flex items-center gap-1">
														<Server className="size-3.5" aria-hidden />
														<span className="text-foreground">
															{item.serviceName}
														</span>
													</span>
												)}
												<span>
													Path{" "}
													<span className="font-mono text-foreground">
														{item.path || "/"}
													</span>
												</span>
												<span>
													Port{" "}
													<span className="font-mono text-foreground">
														{item.port}
													</span>
												</span>
												<span className="text-foreground">
													{item.https ? "HTTPS" : "HTTP"}
												</span>
												{item.certificateType && (
													<span>
														Certificate{" "}
														<span className="text-foreground">
															{item.certificateType}
														</span>
													</span>
												)}
												{item.middlewares?.map((middleware, index) => (
													<span key={`${middleware}-${index}`}>
														Middleware{" "}
														<span className="font-mono text-foreground">
															{middleware}
														</span>
													</span>
												))}
												{!item.host.includes("sslip.io") && (
													<DomainDnsChip domainId={item.domainId} />
												)}
												<TooltipProvider>
													<Tooltip>
														<TooltipTrigger asChild>
															<Badge
																variant="outline"
																className={
																	validationState?.ipMismatch
																		? "bg-yellow-500/10 text-yellow-500 cursor-pointer"
																		: validationState?.isValid
																			? "bg-green-500/10 text-green-500 cursor-pointer"
																			: validationState?.error
																				? "bg-red-500/10 text-red-500 cursor-pointer"
																				: "bg-yellow-500/10 text-yellow-500 cursor-pointer"
																}
																onClick={() => handleValidateDomain(item.host)}
															>
																{validationState?.isLoading ? (
																	<>
																		<Loader2 className="size-3 mr-1 animate-spin" />
																		Checking DNS...
																	</>
																) : validationState?.ipMismatch ? (
																	<>
																		<AlertTriangle className="size-3 mr-1" />
																		Not pointing to this server
																	</>
																) : validationState?.isValid ? (
																	<>
																		<CheckCircle2 className="size-3 mr-1" />
																		{validationState.message &&
																		validationState.cdnProvider
																			? `Behind ${validationState.cdnProvider}`
																			: "DNS valid"}
																	</>
																) : validationState?.error ? (
																	<>
																		<XCircle className="size-3 mr-1" />
																		{validationState.error}
																	</>
																) : (
																	<>
																		<RefreshCw className="size-3 mr-1" />
																		Validate DNS
																	</>
																)}
															</Badge>
														</TooltipTrigger>
														<TooltipContent className="max-w-xs">
															{validationState?.isValid &&
															validationState?.message ? (
																<p>{validationState.message}</p>
															) : validationState?.error ? (
																<div className="flex flex-col gap-1">
																	<p className="font-medium text-red-500">
																		Error:
																	</p>
																	<p>{validationState.error}</p>
																</div>
															) : (
																"Click to validate DNS configuration"
															)}
														</TooltipContent>
													</Tooltip>
												</TooltipProvider>
											</div>
										</div>
									</CardContent>
								</Card>
							);
						})}
					</div>
				)}
			</CardContent>
		</Card>
	);
};
