import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
	ArrowUpDown,
	FolderInput,
	MoreHorizontalIcon,
	Search,
	SearchX,
	TrashIcon,
} from "lucide-react";
import { type ComponentProps, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertBlock } from "~/components/shared/alert-block";
import { BreadcrumbSidebar } from "~/components/shared/breadcrumb-sidebar";
import { DateTooltip } from "~/components/shared/date-tooltip";
import { FocusShortcutInput } from "~/components/shared/focus-shortcut-input";
import {
	Bento,
	EmptyState,
	SPAN,
	type TileSpan,
} from "~/components/shared/layout";
import { useLiveServices } from "~/components/shared/live-status";
import { PageHeader } from "~/components/shared/page-header";
import {
	TileSkeleton,
	useShowAfter,
	useViewportRows,
} from "~/components/shared/skeletons";
import { TagBadge } from "~/components/shared/tag-badge";
import { TagFilter } from "~/components/shared/tag-filter";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { PermissionScope, useScopedPermissions } from "~/hooks/use-permissions";
import { extractServices } from "~/lib/services";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { useDebounce } from "~/utils/hooks/use-debounce";
import { ExportProject } from "../project/export-import/export-project";
import { ImportProject } from "../project/export-import/import-project";
import { HandleProject } from "./handle-project";
import { ProjectEnvironment } from "./project-environment";

export const ShowProjects = () => {
	const utils = api.useUtils();
	const navigate = useNavigate();
	const search = useSearch({ strict: false });
	const urlQuery = typeof search.q === "string" ? search.q : "";
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data, isPending } = api.project.all.useQuery();
	const { data: auth } = api.user.get.useQuery();
	const canTransfer = auth?.role === "owner" || auth?.role === "admin";
	const { data: permissions } = api.user.getPermissions.useQuery();
	const { mutateAsync } = api.project.remove.useMutation();
	const { data: availableTags } = api.tag.all.useQuery();

	const [searchQuery, setSearchQuery] = useState(urlQuery);
	const debouncedSearchQuery = useDebounce(searchQuery, 500);

	const [sortBy, setSortBy] = useState<string>(() => {
		if (typeof window !== "undefined") {
			return localStorage.getItem("projectsSort") || "createdAt-desc";
		}
		return "createdAt-desc";
	});

	const [selectedTagIds, setSelectedTagIds] = useState<string[]>(() => {
		if (typeof window !== "undefined") {
			const saved = localStorage.getItem("projectsTagFilter");
			return saved ? JSON.parse(saved) : [];
		}
		return [];
	});

	useEffect(() => {
		localStorage.setItem("projectsSort", sortBy);
	}, [sortBy]);

	useEffect(() => {
		localStorage.setItem("projectsTagFilter", JSON.stringify(selectedTagIds));
	}, [selectedTagIds]);

	useEffect(() => {
		if (!availableTags) return;
		const validIds = new Set(availableTags.map((t) => t.tagId));
		setSelectedTagIds((prev) => {
			const filtered = prev.filter((id) => validIds.has(id));
			return filtered.length === prev.length ? prev : filtered;
		});
	}, [availableTags]);

	useEffect(() => {
		if (urlQuery !== searchQuery) {
			setSearchQuery(urlQuery);
		}
	}, [urlQuery]);

	useEffect(() => {
		if (debouncedSearchQuery === urlQuery) return;
		navigate({
			to: ".",
			search: (prev) => ({ ...prev, q: debouncedSearchQuery || undefined }),
			replace: true,
		});
	}, [debouncedSearchQuery]);

	const filteredProjects = useMemo(() => {
		if (!data) return [];

		let filtered = data.filter(
			(project) =>
				project.name
					.toLowerCase()
					.includes(debouncedSearchQuery.toLowerCase()) ||
				project.description
					?.toLowerCase()
					.includes(debouncedSearchQuery.toLowerCase()),
		);

		// Filter by selected tags (OR logic: show projects with ANY selected tag)
		if (selectedTagIds.length > 0) {
			filtered = filtered.filter((project) =>
				project.projectTags?.some((pt) =>
					selectedTagIds.includes(pt.tag.tagId),
				),
			);
		}

		// Then sort the filtered results
		const [field, direction] = sortBy.split("-");
		return [...filtered].sort((a, b) => {
			let comparison = 0;
			switch (field) {
				case "name":
					comparison = a.name.localeCompare(b.name);
					break;
				case "createdAt":
					comparison =
						new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
					break;
				case "services": {
					const aTotalServices = a.environments.reduce((total, env) => {
						return (
							total +
							(env.applications?.length || 0) +
							(env.libsql?.length || 0) +
							(env.mariadb?.length || 0) +
							(env.mongo?.length || 0) +
							(env.mysql?.length || 0) +
							(env.postgres?.length || 0) +
							(env.redis?.length || 0) +
							(env.compose?.length || 0)
						);
					}, 0);
					const bTotalServices = b.environments.reduce((total, env) => {
						return (
							total +
							(env.applications?.length || 0) +
							(env.libsql?.length || 0) +
							(env.mariadb?.length || 0) +
							(env.mongo?.length || 0) +
							(env.mysql?.length || 0) +
							(env.postgres?.length || 0) +
							(env.redis?.length || 0) +
							(env.compose?.length || 0)
						);
					}, 0);
					comparison = aTotalServices - bTotalServices;
					break;
				}
				default:
					comparison = 0;
			}
			return direction === "asc" ? comparison : -comparison;
		});
	}, [data, debouncedSearchQuery, sortBy, selectedTagIds]);

	const liveState = useLiveServices();

	return (
		<>
			<BreadcrumbSidebar
				list={[{ name: "Projects", href: "/dashboard/projects" }]}
			/>
			<div className="flex w-full flex-col gap-6">
				<PageHeader
					title="Projects"
					description={
						data
							? `${data.length} ${data.length === 1 ? "project" : "projects"}`
							: "Create and manage your projects."
					}
					actions={
						permissions?.project.create ? (
							<div className="flex gap-2">
								{canTransfer && <ImportProject />}
								<HandleProject />
							</div>
						) : undefined
					}
				/>
				<div className="flex flex-wrap items-center gap-2">
					<div className="relative w-full sm:w-80">
						<FocusShortcutInput
							placeholder="Filter projects"
							value={searchQuery}
							onChange={(e) => setSearchQuery(e.target.value)}
							autoComplete="off"
							className="pl-8"
						/>
						{/* After the input: drawn before it, the field's fill covers the icon. */}
						<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
					</div>
					<TagFilter
						tags={
							availableTags?.map((tag) => ({
								id: tag.tagId,
								name: tag.name,
								color: tag.color || undefined,
							})) || []
						}
						selectedTags={selectedTagIds}
						onTagsChange={setSelectedTagIds}
					/>
					<Select value={sortBy} onValueChange={setSortBy}>
						<SelectTrigger className="w-44" aria-label="Sort projects">
							<ArrowUpDown className="size-3.5 text-muted-foreground" />
							<SelectValue placeholder="Sort by" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="name-asc">Name (A-Z)</SelectItem>
							<SelectItem value="name-desc">Name (Z-A)</SelectItem>
							<SelectItem value="createdAt-desc">Newest first</SelectItem>
							<SelectItem value="createdAt-asc">Oldest first</SelectItem>
							<SelectItem value="services-desc">Most services</SelectItem>
							<SelectItem value="services-asc">Fewest services</SelectItem>
						</SelectContent>
					</Select>
				</div>

				{isPending ? (
					<ProjectGridSkeleton />
				) : filteredProjects.length === 0 ? (
					<EmptyState
						icon={data?.length ? SearchX : FolderInput}
						title={data?.length ? "No projects match" : "No projects yet"}
						description={
							data?.length
								? "Try another name or clear the tag filter."
								: "A project groups the apps, databases and stacks that belong together."
						}
						hints={
							data?.length
								? undefined
								: permissions?.project.create
									? [
											canTransfer
												? "Create a project, or import one from a Dokploy export."
												: "Create a project with New project.",
											"Add an application from a Git repository, a Docker image or a template.",
											"Deploy it, then add a domain and environment variables.",
										]
									: [
											"Ask an admin to create a project or give you access to one.",
											"Projects shared with you appear here.",
										]
						}
					/>
				) : (
					<Bento>
						{filteredProjects.map((project, index) => {
							const services = project.environments.flatMap((env) =>
								extractServices(env as never),
							);
							const tally = {
								running: 0,
								restarting: 0,
								failed: 0,
								stopped: 0,
								deploying: 0,
							};
							for (const service of services) {
								tally[
									liveState(
										service.appName,
										service.serverId,
										service.status,
									).tone
								] += 1;
							}
							const environment =
								project.environments.find((env) => env.isDefault) ||
								project.environments[0];
							const environmentCount = project.environments.length;
							return (
								<article
									key={project.projectId}
									className={cn(
										"t-tile-enter relative flex min-w-0 flex-col gap-3 rounded-xl border border-border/70 bg-card/40 p-4 transition-colors duration-100 hover:border-border hover:bg-muted/30 has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring sm:p-5",
										SPAN[tileSpan(index, filteredProjects.length)],
									)}
								>
									<div className="flex items-start gap-3">
										{project.icon && (
											<img
												src={project.icon}
												alt=""
												loading="lazy"
												referrerPolicy="no-referrer"
												className="size-6 shrink-0 rounded object-contain"
											/>
										)}
										<div className="min-w-0 flex-1">
											<h2 className="truncate text-base leading-6 font-semibold tracking-tight">
												{environment ? (
													<Link
														to="/dashboard/project/$projectId/environment/$environmentId"
														params={{
															projectId: project.projectId,
															environmentId: environment.environmentId,
														}}
														className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none"
													>
														{project.name}
													</Link>
												) : (
													project.name
												)}
											</h2>
											{(project.description || !environment) && (
												<p className="mt-0.5 line-clamp-2 text-[13px] leading-5 text-muted-foreground">
													{environment
														? project.description
														: "No environment you can open"}
												</p>
											)}
										</div>
										<div className="relative z-10 -mt-1 -mr-2 shrink-0">
											<ProjectActions
												projectId={project.projectId}
												canDelete={!!permissions?.project.delete}
												isEmpty={services.length === 0}
												canExport={canTransfer}
												environments={project.environments}
												onDeleted={() => utils.project.all.invalidate()}
												onDelete={mutateAsync}
											/>
										</div>
									</div>
									{project.projectTags?.length > 0 && (
										<div className="flex flex-wrap gap-1">
											{project.projectTags.map((pt) => (
												<TagBadge
													key={pt.tag.tagId}
													name={pt.tag.name}
													color={pt.tag.color}
												/>
											))}
										</div>
									)}
									<div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border/60 pt-3 text-[13px]">
										<ServiceTally tally={tally} total={services.length} />
										<span className="flex items-center gap-1.5 text-xs text-muted-foreground">
											<span className="tabular-nums">
												{environmentCount}{" "}
												{environmentCount === 1
													? "environment"
													: "environments"}
											</span>
											<span aria-hidden>·</span>
											<span className="relative z-10">
												<DateTooltip date={project.createdAt} />
											</span>
										</span>
									</div>
								</article>
							);
						})}
					</Bento>
				)}
			</div>
		</>
	);
};

// Three across; a short last row widens so it never leaves a hole at the end.
const tileSpan = (index: number, total: number): TileSpan => {
	const leftover = total % 3;
	if (leftover === 0 || index < total - leftover) return 4;
	return leftover === 1 ? 12 : 6;
};

const ProjectGridSkeleton = () => {
	const show = useShowAfter();
	const rows = useViewportRows(160, 1, 4);
	if (!show) return <div aria-busy className="min-h-40" />;
	return (
		<div role="status" aria-label="Loading projects">
			<Bento>
				{Array.from({ length: rows * 3 }, (_, tile) => (
					<TileSkeleton key={tile} span={4} lines={2} />
				))}
			</Bento>
		</div>
	);
};

const ServiceTally = ({
	tally,
	total,
}: {
	tally: Record<
		"running" | "restarting" | "failed" | "stopped" | "deploying",
		number
	>;
	total: number;
}) => {
	if (total === 0) return <span className="text-muted-foreground">Empty</span>;
	const parts = [
		{
			key: "failed",
			label: "down",
			dot: "bg-status-failed",
			text: "text-status-failed",
		},
		{
			key: "restarting",
			label: "restarting",
			dot: "bg-status-restarting",
			text: "text-status-restarting",
		},
		{
			key: "deploying",
			label: "deploying",
			dot: "bg-status-deploying",
			text: "",
		},
		{ key: "running", label: "running", dot: "bg-status-running", text: "" },
		{
			key: "stopped",
			label: "stopped",
			dot: "bg-status-stopped",
			text: "text-muted-foreground",
		},
	] as const;
	return (
		<span className="flex flex-wrap items-center gap-x-3 gap-y-1">
			{parts
				.filter((part) => tally[part.key] > 0)
				.map((part) => (
					<span
						key={part.key}
						className={`inline-flex items-center gap-1.5 ${part.text}`}
					>
						<span className={`size-1.5 rounded-full ${part.dot}`} />
						{tally[part.key]} {part.label}
					</span>
				))}
		</span>
	);
};

const ProjectActions = ({
	projectId,
	canDelete,
	isEmpty,
	canExport,
	environments,
	onDelete,
	onDeleted,
}: {
	projectId: string;
	canDelete: boolean;
	isEmpty: boolean;
	canExport: boolean;
	environments: ComponentProps<typeof ExportProject>["environments"];
	onDelete: (input: { projectId: string }) => Promise<unknown>;
	onDeleted: () => void;
}) => {
	const { data: permissions } = useScopedPermissions({ projectId });
	const canEdit = !!permissions?.projectEnvVars.write;
	const canReadVars = !!permissions?.projectEnvVars.read;
	const canDeleteHere = canDelete && !!permissions?.project.delete;
	if (!canReadVars && !canEdit && !canExport && !canDeleteHere) return null;
	return (
		<PermissionScope scope={{ projectId }}>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button variant="ghost" size="icon-sm" aria-label="Project actions">
						<MoreHorizontalIcon className="size-4" />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-52">
					<ProjectEnvironment projectId={projectId} />
					{canEdit && <HandleProject projectId={projectId} />}
					{canExport && (
						<ExportProject projectId={projectId} environments={environments} />
					)}
					{canDeleteHere && (
						<AlertDialog>
							<AlertDialogTrigger asChild>
								<DropdownMenuItem
									variant="destructive"
									onSelect={(event) => event.preventDefault()}
								>
									<TrashIcon className="size-4" />
									Delete project
								</DropdownMenuItem>
							</AlertDialogTrigger>
							<AlertDialogContent>
								<AlertDialogHeader>
									<AlertDialogTitle>Delete this project?</AlertDialogTitle>
									{isEmpty ? (
										<AlertDialogDescription>
											This cannot be undone.
										</AlertDialogDescription>
									) : (
										<AlertBlock type="warning">
											It still has services. Delete them first.
										</AlertBlock>
									)}
								</AlertDialogHeader>
								<AlertDialogFooter>
									<AlertDialogCancel>Cancel</AlertDialogCancel>
									<AlertDialogAction
										disabled={!isEmpty}
										onClick={async () => {
											await onDelete({ projectId })
												.then(() => toast.success("Project deleted"))
												.catch(() => toast.error("The project was not deleted"))
												.finally(onDeleted);
										}}
									>
										Delete
									</AlertDialogAction>
								</AlertDialogFooter>
							</AlertDialogContent>
						</AlertDialog>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
		</PermissionScope>
	);
};
