import type { OverviewDomainSortBy } from "@dokploy/server/services/overview-shared";
import { sortOverviewDomains } from "@dokploy/server/services/overview-shared";
import { Link } from "@tanstack/react-router";
import { ExternalLink, Globe } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
	Stat,
	StatStrip,
	StatStripSkeleton,
} from "~/components/dashboard/analytics/observe-ui";
import { COMPOSE_REDEPLOY_TOAST } from "~/components/dashboard/application/domains/redeploy-hint";
import { DateTooltip } from "~/components/shared/date-tooltip";
import { EmptyState } from "~/components/shared/layout";
import { ListSkeleton } from "~/components/shared/skeletons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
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
import { useSortPreference } from "~/hooks/use-sort-preference";
import { api } from "~/utils/api";

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200];

const SORT_OPTIONS: { value: OverviewDomainSortBy; label: string }[] = [
	{ value: "createdAt-desc", label: "Newest first" },
	{ value: "createdAt-asc", label: "Oldest first" },
	{ value: "port-asc", label: "Port (low-high)" },
	{ value: "port-desc", label: "Port (high-low)" },
];

const SORT_VALUES = SORT_OPTIONS.map((opt) => opt.value);

export const ShowOverviewDomains = () => {
	const utils = api.useUtils();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const canToggleDomain = permissions?.domain.create ?? false;

	const { data: domains, isLoading } = api.overview.domains.useQuery();
	const { data: allProjects } = api.project.all.useQuery();

	const { mutateAsync: toggleEnable, isPending: isToggling } =
		api.domain.toggleEnable.useMutation();

	const [selectedProjectId, setSelectedProjectId] = useState("all");
	const [selectedStatus, setSelectedStatus] = useState("all");
	const [selectedSsl, setSelectedSsl] = useState("all");
	const [selectedPort, setSelectedPort] = useState("all");
	const [sortBy, setSort] = useSortPreference<OverviewDomainSortBy>(
		"overviewDomainsSort",
		"createdAt-desc",
		SORT_VALUES,
	);

	const handleToggleEnable = async (
		domain: NonNullable<typeof domains>[number],
	) => {
		try {
			const result = await toggleEnable({ domainId: domain.domainId });
			utils.overview.domains.invalidate();
			toast.success(
				result.enabled ? "Domain enabled" : "Domain disabled",
				result.requiresRedeploy
					? { description: COMPOSE_REDEPLOY_TOAST }
					: undefined,
			);
		} catch {
			toast.error(`Error updating "${domain.host}"`);
		}
	};

	const availablePorts = useMemo(() => {
		if (!domains) return [];
		const ports = new Set<number>();
		for (const domain of domains) {
			if (domain.port !== null) ports.add(domain.port);
		}
		return Array.from(ports).sort((a, b) => a - b);
	}, [domains]);

	const filteredDomains = useMemo(() => {
		if (!domains) return [];
		const filtered = domains.filter(
			(domain) =>
				(selectedProjectId === "all" ||
					domain.projectId === selectedProjectId) &&
				(selectedStatus === "all" ||
					(selectedStatus === "enabled" ? domain.enabled : !domain.enabled)) &&
				(selectedSsl === "all" ||
					(selectedSsl === "https" ? domain.https : !domain.https)) &&
				(selectedPort === "all" || domain.port === Number(selectedPort)),
		);
		return sortOverviewDomains(filtered, sortBy);
	}, [
		domains,
		selectedProjectId,
		selectedStatus,
		selectedSsl,
		selectedPort,
		sortBy,
	]);

	const [pageSize, setPageSize] = useState(50);
	const [pageIndex, setPageIndex] = useState(0);
	const pageCount = Math.max(1, Math.ceil(filteredDomains.length / pageSize));
	const currentPageIndex = Math.min(pageIndex, pageCount - 1);
	const pagedDomains = filteredDomains.slice(
		currentPageIndex * pageSize,
		currentPageIndex * pageSize + pageSize,
	);

	const summary = {
		total: domains?.length ?? 0,
		enabled: domains?.filter((domain) => domain.enabled).length ?? 0,
		https: domains?.filter((domain) => domain.https).length ?? 0,
		projects: new Set(domains?.map((domain) => domain.projectId)).size,
	};

	return (
		<div className="flex w-full flex-col gap-4">
			{isLoading ? (
				<StatStripSkeleton />
			) : (
				<StatStrip>
					<Stat
						label="Domains"
						value={summary.total}
						caption={`${summary.projects} ${summary.projects === 1 ? "project" : "projects"}`}
					/>
					<Stat
						label="Enabled"
						value={summary.enabled}
						caption={`${summary.total - summary.enabled} disabled`}
					/>
					<Stat
						label="HTTPS"
						value={summary.https}
						caption={`${summary.total - summary.https} on HTTP`}
					/>
					<Stat label="Ports" value={availablePorts.length} />
				</StatStrip>
			)}
			<div className="flex flex-col gap-4">
				<div className="flex flex-wrap items-center gap-2">
					<Select
						value={selectedProjectId}
						onValueChange={setSelectedProjectId}
					>
						<SelectTrigger className="w-[160px]">
							<SelectValue placeholder="Project" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All projects</SelectItem>
							{allProjects?.map((project) => (
								<SelectItem key={project.projectId} value={project.projectId}>
									{project.name}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select value={selectedStatus} onValueChange={setSelectedStatus}>
						<SelectTrigger className="w-[130px]">
							<SelectValue placeholder="Status" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All statuses</SelectItem>
							<SelectItem value="enabled">Enabled</SelectItem>
							<SelectItem value="disabled">Disabled</SelectItem>
						</SelectContent>
					</Select>
					<Select value={selectedSsl} onValueChange={setSelectedSsl}>
						<SelectTrigger className="w-[130px]">
							<SelectValue placeholder="SSL" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">HTTP & HTTPS</SelectItem>
							<SelectItem value="https">HTTPS only</SelectItem>
							<SelectItem value="http">HTTP only</SelectItem>
						</SelectContent>
					</Select>
					{availablePorts.length > 0 && (
						<Select value={selectedPort} onValueChange={setSelectedPort}>
							<SelectTrigger className="w-[120px]">
								<SelectValue placeholder="Port" />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="all">All ports</SelectItem>
								{availablePorts.map((port) => (
									<SelectItem key={port} value={String(port)}>
										{port}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					)}
					<Select
						value={sortBy}
						onValueChange={(v) => setSort(v as OverviewDomainSortBy)}
					>
						<SelectTrigger className="w-[170px]">
							<SelectValue placeholder="Sort by..." />
						</SelectTrigger>
						<SelectContent>
							{SORT_OPTIONS.map((opt) => (
								<SelectItem key={opt.value} value={opt.value}>
									{opt.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>

				{isLoading && <ListSkeleton rowHeight={57} columns={5} />}

				{!isLoading && filteredDomains.length === 0 && (
					<EmptyState
						icon={Globe}
						title="No domains match the current filters"
						description="Pick another project, status, protocol or port."
					/>
				)}

				{!isLoading && filteredDomains.length > 0 && (
					<>
						<div className="overflow-hidden rounded-lg border border-border">
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead>Service</TableHead>
										<TableHead>Host</TableHead>
										<TableHead>Path</TableHead>
										<TableHead className="text-right">Port</TableHead>
										<TableHead>Entrypoint</TableHead>
										<TableHead>Protocol</TableHead>
										<TableHead>Certificate</TableHead>
										<TableHead>Created</TableHead>
										<TableHead>Enabled</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{pagedDomains.map((domain) => {
										const href = `/dashboard/project/${domain.projectId}/environment/${domain.environmentId}/services/${domain.serviceOwnerType}/${domain.serviceOwnerId}`;
										return (
											<TableRow key={domain.domainId}>
												<TableCell>
													<Link to={href} className="flex flex-col min-w-0">
														<span className="font-medium truncate">
															{domain.serviceName}
														</span>
														<span className="text-xs font-normal text-muted-foreground">
															{domain.projectName} / {domain.environmentName}
														</span>
													</Link>
												</TableCell>
												<TableCell>
													<a
														className="flex items-center gap-2 font-medium hover:underline"
														target="_blank"
														href={`${domain.https ? "https" : "http"}://${domain.host}${domain.path}`}
														rel="noopener"
													>
														{domain.host}
														<ExternalLink className="size-3" />
													</a>
												</TableCell>
												<TableCell>
													<span className="font-mono text-sm">
														{domain.path || "/"}
													</span>
												</TableCell>
												<TableCell className="text-right font-mono text-[13px] tabular-nums">
													{domain.port}
												</TableCell>
												<TableCell>
													{domain.customEntrypoint ? (
														<span className="font-mono text-sm">
															{domain.customEntrypoint}
														</span>
													) : (
														<span className="text-muted-foreground">—</span>
													)}
												</TableCell>
												<TableCell>{domain.https ? "HTTPS" : "HTTP"}</TableCell>
												<TableCell>
													<span className="text-muted-foreground capitalize">
														{domain.certificateType}
													</span>
												</TableCell>
												<TableCell>
													<DateTooltip date={domain.createdAt} />
												</TableCell>
												<TableCell>
													{canToggleDomain ? (
														<TooltipProvider>
															<Tooltip>
																<TooltipTrigger asChild>
																	<div className="flex items-center">
																		<Switch
																			checked={domain.enabled}
																			onCheckedChange={() =>
																				handleToggleEnable(domain)
																			}
																			disabled={isToggling}
																		/>
																	</div>
																</TooltipTrigger>
																<TooltipContent>
																	<p>
																		{domain.enabled
																			? "Domain is active. Toggle to disable routing without deleting it."
																			: "Domain is disabled and not routed. Toggle to enable it again."}
																	</p>
																</TooltipContent>
															</Tooltip>
														</TooltipProvider>
													) : (
														<Badge
															variant={domain.enabled ? "outline" : "secondary"}
														>
															{domain.enabled ? "Enabled" : "Disabled"}
														</Badge>
													)}
												</TableCell>
											</TableRow>
										);
									})}
								</TableBody>
							</Table>
						</div>

						<div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground tabular-nums">
							<span>
								{filteredDomains.length}{" "}
								{filteredDomains.length === 1 ? "domain" : "domains"} total
							</span>
							<div className="flex flex-wrap items-center gap-3">
								<div className="flex items-center gap-2">
									<span className="whitespace-nowrap">Rows per page</span>
									<Select
										value={String(pageSize)}
										onValueChange={(value) => {
											setPageSize(Number(value));
											setPageIndex(0);
										}}
									>
										<SelectTrigger className="w-[80px] h-8">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{PAGE_SIZE_OPTIONS.map((size) => (
												<SelectItem key={size} value={String(size)}>
													{size}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>
								<span className="whitespace-nowrap">
									Page {currentPageIndex + 1} of {pageCount}
								</span>
								<div className="flex gap-2">
									<Button
										variant="outline"
										size="sm"
										onClick={() => setPageIndex(currentPageIndex - 1)}
										disabled={currentPageIndex === 0}
									>
										Previous
									</Button>
									<Button
										variant="outline"
										size="sm"
										onClick={() => setPageIndex(currentPageIndex + 1)}
										disabled={currentPageIndex + 1 >= pageCount}
									>
										Next
									</Button>
								</div>
							</div>
						</div>
					</>
				)}
			</div>
		</div>
	);
};
