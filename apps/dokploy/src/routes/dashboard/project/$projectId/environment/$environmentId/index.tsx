import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import {
	Ban,
	Check,
	CheckCircle2,
	ChevronDown,
	ChevronsUpDown,
	CircuitBoard,
	FolderInput,
	GlobeIcon,
	Play,
	PlusIcon,
	RefreshCw,
	Search,
	SearchX,
	ServerIcon,
	Trash2,
	Users,
	Variable,
	X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ProjectCiSummary } from "~/components/abhash/ci/ci-service";
import { ProjectWorkflowFinder } from "~/components/abhash/ci/ci-workflows";
import { DeployGuardsSheet } from "~/components/abhash/deploys/deploy-guards";
import { AddFromRepository } from "~/components/abhash/github/add-from-repository";
import { AddAiAssistant } from "~/components/dashboard/project/add-ai-assistant";
import { AddApplication } from "~/components/dashboard/project/add-application";
import { AddCompose } from "~/components/dashboard/project/add-compose";
import { AddDatabase } from "~/components/dashboard/project/add-database";
import { AddImport } from "~/components/dashboard/project/add-import";
import { AddTemplate } from "~/components/dashboard/project/add-template";
import { AdvancedEnvironmentSelector } from "~/components/dashboard/project/advanced-environment-selector";
import { DuplicateProject } from "~/components/dashboard/project/duplicate-project";
import { EnvironmentVariables } from "~/components/dashboard/project/environment-variables";
import { ProjectNotifications } from "~/components/dashboard/project/project-notifications";
import { ProjectEnvironment } from "~/components/dashboard/projects/project-environment";
import { ProjectAccessDialog } from "~/components/dashboard/settings/users/project-assignments/project-access-dialog";
import {
	LibsqlIcon,
	MariadbIcon,
	MongodbIcon,
	MysqlIcon,
	PostgresqlIcon,
	RedisIcon,
} from "~/components/icons/data-tools-icons";
import { AdvanceBreadcrumb } from "~/components/shared/advance-breadcrumb";
import { AlertBlock } from "~/components/shared/alert-block";
import { DateTooltip } from "~/components/shared/date-tooltip";
import { DialogAction } from "~/components/shared/dialog-action";
import { FocusShortcutInput } from "~/components/shared/focus-shortcut-input";
import { Bento, EmptyState, Tile } from "~/components/shared/layout";
import {
	type LiveState,
	StatusPill,
	storedState,
	useLiveServices,
} from "~/components/shared/live-status";
import { PageHeader } from "~/components/shared/page-header";
import {
	headerCheckState,
	SelectionAction,
	SelectionBar,
	useSelection,
} from "~/components/shared/selection-bar";
import { SERVICE_TYPE_OPTIONS } from "~/components/shared/service-type-icon";
import {
	ListSkeleton,
	TileSkeleton,
	useShowAfter,
} from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "~/components/ui/command";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuLabel,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "~/components/ui/context-menu";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "~/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { PermissionScope, useScopedPermissions } from "~/hooks/use-permissions";
import { pageTitle } from "~/lib/head";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { useServiceActions } from "~/utils/hooks/use-service-actions";

type Services = {
	appName?: string;
	serverId?: string | null;
	serverName?: string | null;
	name: string;
	type:
		| "mariadb"
		| "application"
		| "postgres"
		| "mysql"
		| "mongo"
		| "redis"
		| "compose"
		| "libsql";
	description?: string | null;
	id: string;
	createdAt: string;
	status?: "idle" | "running" | "done" | "error";
	lastDeployDate?: Date | null;
	icon?: string | null;
};

type Environment = RouterOutputs["environment"]["one"];

type Tone = LiveState["tone"];

const TONES: { tone: Tone; label: string; dot: string }[] = [
	{ tone: "running", label: "Running", dot: "bg-status-running" },
	{ tone: "deploying", label: "Deploying", dot: "bg-status-deploying" },
	{ tone: "restarting", label: "Restarting", dot: "bg-status-restarting" },
	{ tone: "failed", label: "Failed", dot: "bg-status-failed" },
	{ tone: "stopped", label: "Stopped", dot: "bg-status-stopped" },
];

const SummaryRow = ({
	active,
	onClick,
	leading,
	label,
	count,
}: {
	active: boolean;
	onClick: () => void;
	leading: React.ReactNode;
	label: React.ReactNode;
	count: number;
}) => (
	<li>
		<button
			type="button"
			aria-pressed={active}
			onClick={onClick}
			className={cn(
				"-mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 py-1.5 text-[13px] transition-colors duration-100 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
				active && "bg-muted",
			)}
		>
			{leading}
			<span className="min-w-0 flex-1 truncate text-left">{label}</span>
			<span className="tabular-nums text-muted-foreground">{count}</span>
		</button>
	</li>
);

const EnvironmentSkeleton = () => {
	const show = useShowAfter();
	if (!show) return <div aria-busy className="min-h-40" />;
	return (
		<div className="flex w-full flex-col gap-6 pt-4">
			<Bento>
				<TileSkeleton span={4} lines={3} />
				<TileSkeleton span={4} lines={3} />
				<TileSkeleton span={4} lines={3} />
			</Bento>
			<ListSkeleton rowHeight={56} columns={4} />
		</div>
	);
};

const extractServicesFromEnvironment = (
	environment: Environment | undefined,
) => {
	if (!environment) return [];

	const allServices: Services[] = [];

	const applications: Services[] =
		environment.applications?.map((item) => {
			// Get the most recent deployment date
			let lastDeployDate: Date | null = null;
			const deployments = (item as any).deployments;
			if (deployments && deployments.length > 0) {
				for (const deployment of deployments) {
					const deployDate = new Date(
						deployment.finishedAt ||
							deployment.startedAt ||
							deployment.createdAt,
					);
					if (!lastDeployDate || deployDate > lastDeployDate) {
						lastDeployDate = deployDate;
					}
				}
			}
			return {
				name: item.name,
				appName: item.appName,
				type: "application",
				id: item.applicationId,
				createdAt: item.createdAt,
				status: item.applicationStatus,
				description: item.description,
				serverId: item.serverId,
				serverName: item?.server?.name || null,
				lastDeployDate,
				icon: item.icon || null,
			};
		}) || [];

	const mariadb: Services[] =
		environment.mariadb?.map((item) => ({
			name: item.name,
			appName: item.appName,
			type: "mariadb",
			id: item.mariadbId,
			createdAt: item.createdAt,
			status: item.applicationStatus,
			description: item.description,
			serverId: item.serverId,
			serverName: item?.server?.name || null,
		})) || [];

	const postgres: Services[] =
		environment.postgres?.map((item) => ({
			name: item.name,
			appName: item.appName,
			type: "postgres",
			id: item.postgresId,
			createdAt: item.createdAt,
			status: item.applicationStatus,
			description: item.description,
			serverId: item.serverId,
			serverName: item?.server?.name || null,
		})) || [];

	const mongo: Services[] =
		environment.mongo?.map((item) => ({
			name: item.name,
			appName: item.appName,
			type: "mongo",
			id: item.mongoId,
			createdAt: item.createdAt,
			status: item.applicationStatus,
			description: item.description,
			serverId: item.serverId,
			serverName: item?.server?.name || null,
		})) || [];

	const redis: Services[] =
		environment.redis?.map((item) => ({
			name: item.name,
			appName: item.appName,
			type: "redis",
			id: item.redisId,
			createdAt: item.createdAt,
			status: item.applicationStatus,
			description: item.description,
			serverId: item.serverId,
			serverName: item?.server?.name || null,
		})) || [];

	const mysql: Services[] =
		environment.mysql?.map((item) => ({
			name: item.name,
			appName: item.appName,
			type: "mysql",
			id: item.mysqlId,
			createdAt: item.createdAt,
			status: item.applicationStatus,
			description: item.description,
			serverId: item.serverId,
			serverName: item?.server?.name || null,
		})) || [];

	const compose: Services[] =
		environment.compose?.map((item) => {
			// Get the most recent deployment date
			let lastDeployDate: Date | null = null;
			const deployments = (item as any).deployments;
			if (deployments && deployments.length > 0) {
				for (const deployment of deployments) {
					const deployDate = new Date(
						deployment.finishedAt ||
							deployment.startedAt ||
							deployment.createdAt,
					);
					if (!lastDeployDate || deployDate > lastDeployDate) {
						lastDeployDate = deployDate;
					}
				}
			}
			return {
				name: item.name,
				appName: item.appName,
				type: "compose",
				id: item.composeId,
				createdAt: item.createdAt,
				status: item.composeStatus,
				description: item.description,
				serverId: item.serverId,
				serverName: item?.server?.name || null,
				lastDeployDate,
				icon: item.icon || null,
			};
		}) || [];

	const libsql: Services[] =
		environment.libsql?.map((item) => ({
			name: item.name,
			appName: item.appName,
			type: "libsql",
			id: item.libsqlId,
			createdAt: item.createdAt,
			status: item.applicationStatus,
			description: item.description,
			serverId: item.serverId,
			serverName: item?.server?.name || null,
		})) || [];

	allServices.push(
		...applications,
		...compose,
		...libsql,
		...mysql,
		...redis,
		...mongo,
		...postgres,
		...mariadb,
	);

	allServices.sort((a, b) => {
		return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
	});

	return allServices;
};

export const Route = createFileRoute(
	"/dashboard/project/$projectId/environment/$environmentId/",
)({
	loader: async ({ context, params }) => {
		const project = await context.trpc.project.one
			.fetch({ projectId: params.projectId })
			.catch(() => null);
		if (!project) {
			throw redirect({ to: "/" });
		}
		const environment = await context.trpc.environment.one
			.fetch({ environmentId: params.environmentId })
			.catch(() => null);
		if (!environment) {
			const accessibleEnvironments = await context.trpc.environment.byProjectId
				.fetch({ projectId: params.projectId })
				.catch(() => null);
			if (!accessibleEnvironments) {
				throw redirect({ to: "/" });
			}
			const targetEnv =
				accessibleEnvironments.find((env) => env.isDefault) ||
				accessibleEnvironments[0];
			if (targetEnv) {
				throw redirect({
					to: "/dashboard/project/$projectId/environment/$environmentId",
					params: {
						projectId: params.projectId,
						environmentId: targetEnv.environmentId,
					},
				});
			}
			throw redirect({ to: "/dashboard/home" });
		}
		const environments = await context.trpc.environment.byProjectId
			.fetch({ projectId: params.projectId })
			.catch(() => null);
		if (!environments) {
			throw redirect({ to: "/" });
		}
		return { name: environment.name, projectName: project.name };
	},
	head: ({ matches, loaderData }) =>
		pageTitle(
			matches,
			`Environment: ${loaderData?.name} | ${loaderData?.projectName}`,
		),
	component: ScopedPage,
});

function ScopedPage() {
	const { environmentId } = Route.useParams();
	return (
		<PermissionScope scope={{ environmentId }}>
			<EnvironmentPage />
		</PermissionScope>
	);
}

function EnvironmentPage() {
	const utils = api.useUtils();
	const liveState = useLiveServices();
	const [isBulkActionLoading, setIsBulkActionLoading] = useState(false);
	const { projectId, environmentId } = Route.useParams();
	const { data: auth } = api.user.get.useQuery();
	const { data: permissions } = useScopedPermissions({ environmentId });
	// Creating a service is checked against the project, not the environment.
	const { data: projectPermissions } = useScopedPermissions({ projectId });
	const canDeploy = !!permissions?.deployment.create;
	const canMove = !!permissions?.service.create;
	const canDelete = !!permissions?.service.delete;
	const canSelect = canDeploy || canMove || canDelete;

	const { data: environments } = api.environment.byProjectId.useQuery({
		projectId: projectId,
	});
	const environmentDropdownItems =
		environments?.map((env) => ({
			name: env.name,
			href: `/dashboard/project/${projectId}/environment/${env.environmentId}`,
		})) || [];

	const [sortBy, setSortBy] = useState<string>(() => {
		if (typeof window !== "undefined") {
			return localStorage.getItem("servicesSort") || "lastDeploy-desc";
		}
		return "lastDeploy-desc";
	});

	useEffect(() => {
		localStorage.setItem("servicesSort", sortBy);
	}, [sortBy]);

	const sortServices = (services: Services[]) => {
		const [field, direction] = sortBy.split("-");
		return [...services].sort((a, b) => {
			let comparison = 0;
			switch (field) {
				case "name":
					comparison = a.name.localeCompare(b.name);
					break;
				case "type":
					comparison = a.type.localeCompare(b.type);
					break;
				case "createdAt":
					comparison =
						new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
					break;
				case "lastDeploy": {
					const aLastDeploy = a.lastDeployDate;
					const bLastDeploy = b.lastDeployDate;

					if (direction === "desc") {
						// For "desc" (newest first): services with deployments first, then those without
						if (!aLastDeploy && !bLastDeploy) {
							comparison = 0;
						} else if (!aLastDeploy) {
							comparison = 1; // a (no deploy) goes after b (has deploy)
						} else if (!bLastDeploy) {
							comparison = -1; // a (has deploy) goes before b (no deploy)
						} else {
							// Both have deployments: newest first (negative if a is newer)
							comparison = bLastDeploy.getTime() - aLastDeploy.getTime();
						}
					} else {
						// For "asc" (oldest first): services with deployments first, then those without
						if (!aLastDeploy && !bLastDeploy) {
							comparison = 0;
						} else if (!aLastDeploy) {
							comparison = 1; // a (no deploy) goes after b (has deploy)
						} else if (!bLastDeploy) {
							comparison = -1; // a (has deploy) goes before b (no deploy)
						} else {
							// Both have deployments: oldest first
							comparison = aLastDeploy.getTime() - bLastDeploy.getTime();
						}
					}
					break;
				}
				default:
					comparison = 0;
			}
			// For other fields, apply direction normally
			if (field !== "lastDeploy") {
				return direction === "asc" ? comparison : -comparison;
			}
			return comparison;
		});
	};

	const {
		data: projectData,
		isLoading,
		refetch,
	} = api.project.one.useQuery({ projectId });
	const { data: currentEnvironment } = api.environment.one.useQuery({
		environmentId,
	});

	const [isMoveDialogOpen, setIsMoveDialogOpen] = useState(false);
	const [selectedTargetProject, setSelectedTargetProject] =
		useState<string>("");
	const [selectedTargetEnvironment, setSelectedTargetEnvironment] =
		useState<string>("");

	const { data: moveTargets } = api.serviceScope.createTargets.useQuery(
		undefined,
		{ enabled: isMoveDialogOpen },
	);
	const allProjects = moveTargets?.filter((project) =>
		project.environments.some((env) => env.environmentId !== environmentId),
	);
	const selectedProjectEnvironments = allProjects?.find(
		(project) => project.projectId === selectedTargetProject,
	)?.environments;

	const emptyServices =
		!currentEnvironment ||
		((currentEnvironment.mariadb?.length || 0) === 0 &&
			(currentEnvironment.mongo?.length || 0) === 0 &&
			(currentEnvironment.mysql?.length || 0) === 0 &&
			(currentEnvironment.postgres?.length || 0) === 0 &&
			(currentEnvironment.redis?.length || 0) === 0 &&
			(currentEnvironment.applications?.length || 0) === 0 &&
			(currentEnvironment.compose?.length || 0) === 0 &&
			(currentEnvironment.libsql?.length || 0) === 0);

	const applications = extractServicesFromEnvironment(currentEnvironment);

	const [searchQuery, setSearchQuery] = useState("");
	const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
	const [openCombobox, setOpenCombobox] = useState(false);
	const [isBulkDeleteDialogOpen, setIsBulkDeleteDialogOpen] = useState(false);
	const [deleteVolumes, setDeleteVolumes] = useState(false);
	const [selectedServerId, setSelectedServerId] = useState<string>("all");
	const [selectedTone, setSelectedTone] = useState<Tone | "all">("all");
	const [serviceToDelete, setServiceToDelete] = useState<Services | null>(null);

	const handleServiceSelect = (serviceId: string, event: React.MouseEvent) => {
		if (!canSelect) return;
		event.preventDefault();
		event.stopPropagation();
		selection.toggle(serviceId);
	};

	const { runServiceAction } = useServiceActions();

	const handleBulkStart = async () => {
		let success = 0;
		setIsBulkActionLoading(true);
		for (const serviceId of selectedServices) {
			try {
				const service = filteredServices.find((s) => s.id === serviceId);
				if (!service) continue;

				await runServiceAction("start", service);
				success++;
			} catch {
				toast.error(`Error starting service ${serviceId}`);
			}
		}
		if (success > 0) {
			toast.success(`${success} services started successfully`);
			refetch();
		}
		setIsBulkActionLoading(false);
		selection.clear();
	};

	const handleBulkStop = async () => {
		let success = 0;
		setIsBulkActionLoading(true);
		for (const serviceId of selectedServices) {
			try {
				const service = filteredServices.find((s) => s.id === serviceId);
				if (!service) continue;

				await runServiceAction("stop", service);
				success++;
			} catch {
				toast.error(`Error stopping service ${serviceId}`);
			}
		}
		if (success > 0) {
			toast.success(`${success} services stopped successfully`);
			refetch();
		}
		selection.clear();
		setIsBulkActionLoading(false);
	};

	const handleBulkMove = async () => {
		if (!selectedTargetProject) {
			toast.error("Please select a target project");
			return;
		}
		if (!selectedTargetEnvironment) {
			toast.error("Please select a target environment");
			return;
		}

		let success = 0;
		setIsBulkActionLoading(true);
		for (const serviceId of selectedServices) {
			try {
				const service = filteredServices.find((s) => s.id === serviceId);
				if (!service) continue;

				// TODO: Update move APIs to use targetEnvironmentId instead of targetProjectId
				await runServiceAction("move", service, {
					targetEnvironmentId: selectedTargetEnvironment,
				});
				await utils.environment.one.invalidate({
					environmentId,
				});
				success++;
			} catch (error) {
				toast.error(
					`Error moving service ${serviceId}: ${error instanceof Error ? error.message : "Unknown error"}`,
				);
			}
		}
		if (success > 0) {
			toast.success(`${success} services moved successfully`);
			refetch();
		}
		selection.clear();
		setIsMoveDialogOpen(false);
		setIsBulkActionLoading(false);
		// Reset move dialog state
		setSelectedTargetProject("");
		setSelectedTargetEnvironment("");
	};

	const handleBulkDelete = async (deleteVolumes = false) => {
		let success = 0;
		setIsBulkActionLoading(true);
		for (const serviceId of selectedServices) {
			try {
				const service = filteredServices.find((s) => s.id === serviceId);
				if (!service) continue;

				await runServiceAction("delete", service, { deleteVolumes });
				await utils.environment.one.invalidate({
					environmentId,
				});
				success++;
			} catch (error) {
				toast.error(
					`Error deleting service ${serviceId}: ${error instanceof Error ? error.message : "Unknown error"}`,
				);
			}
		}
		if (success > 0) {
			toast.success(`${success} services deleted successfully`);
			refetch();
		}
		selection.clear();
		setIsBulkActionLoading(false);
	};

	const handleBulkDeploy = async () => {
		let success = 0;
		let failed = 0;
		setIsBulkActionLoading(true);

		for (const serviceId of selectedServices) {
			try {
				const service = filteredServices.find((s) => s.id === serviceId);
				if (!service) continue;

				await runServiceAction("deploy", service);
				success++;
			} catch (error) {
				failed++;
				toast.error(
					`Error deploying service ${serviceId}: ${error instanceof Error ? error.message : "Unknown error"}`,
				);
			}
		}
		if (success > 0) {
			toast.success(
				`${success} service${success !== 1 ? "s" : ""} queued for deployment`,
			);
		}
		if (failed > 0) {
			toast.error(
				`${failed} service${failed !== 1 ? "s" : ""} failed to deploy`,
			);
		}

		selection.clear();
		setIsBulkActionLoading(false);
	};

	const handleServiceAction = async (
		service: Services,
		action: "start" | "stop" | "deploy",
	) => {
		const actionLabels = {
			start: { loading: "Starting", success: "started", error: "starting" },
			stop: { loading: "Stopping", success: "stopped", error: "stopping" },
			deploy: {
				loading: "Deploying",
				success: "queued for deployment",
				error: "deploying",
			},
		};

		const labels = actionLabels[action];

		toast.promise(
			(async () => {
				await runServiceAction(action, service);
			})(),
			{
				loading: `${labels.loading} ${service.name}...`,
				success: () => {
					utils.environment.one.invalidate({ environmentId });
					return `${service.name} ${labels.success} successfully`;
				},
				error: (error) =>
					`Error ${labels.error} ${service.name}: ${error instanceof Error ? error.message : "Unknown error"}`,
			},
		);
	};

	const closeServiceDeleteDialog = () => {
		setServiceToDelete(null);
		setDeleteVolumes(false);
	};

	const handleServiceDelete = async (
		service: Services,
		deleteVolumes = false,
	) => {
		toast.promise(
			(async () => {
				await runServiceAction("delete", service, { deleteVolumes });
			})(),
			{
				loading: `Deleting ${service.name}...`,
				success: () => {
					utils.environment.one.invalidate({ environmentId });
					return `${service.name} deleted successfully`;
				},
				error: (error) =>
					`Error deleting ${service.name}: ${error instanceof Error ? error.message : "Unknown error"}`,
			},
		);
		closeServiceDeleteDialog();
	};

	// Get unique servers from services
	const availableServers = useMemo(() => {
		if (!applications) return [];
		const servers = new Map<string, { serverId: string; serverName: string }>();
		applications.forEach((service) => {
			if (service.serverId && service.serverName) {
				servers.set(service.serverId, {
					serverId: service.serverId,
					serverName: service.serverName,
				});
			}
		});
		return Array.from(servers.values());
	}, [applications]);

	// Check if there are services without a server (Dokploy server)
	const hasServicesWithoutServer = useMemo(() => {
		if (!applications) return false;
		return applications.some((service) => !service.serverId);
	}, [applications]);

	const stateOf = (service: Services) =>
		service.appName
			? liveState(service.appName, service.serverId, service.status)
			: storedState(service.status);

	const filteredServices = useMemo(() => {
		if (!applications) return [];
		const filtered = applications.filter(
			(service) =>
				(service.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
					service.description
						?.toLowerCase()
						.includes(searchQuery.toLowerCase())) &&
				(selectedTypes.length === 0 || selectedTypes.includes(service.type)) &&
				(selectedServerId === "" ||
					selectedServerId === "all" ||
					(selectedServerId === "dokploy-server" && !service.serverId) ||
					service.serverId === selectedServerId) &&
				(selectedTone === "all" || stateOf(service).tone === selectedTone),
		);
		return sortServices(filtered);
	}, [
		applications,
		searchQuery,
		selectedTypes,
		selectedServerId,
		selectedTone,
		sortBy,
		liveState,
	]);

	const visibleIds = useMemo(
		() => filteredServices.map((service) => service.id),
		[filteredServices],
	);
	const selection = useSelection(visibleIds);
	const selectedServices = selection.selected;

	const selectedServicesWithRunningStatus = useMemo(() => {
		return filteredServices.filter(
			(service) =>
				selection.isSelected(service.id) && service.status === "running",
		);
	}, [filteredServices, selectedServices]);

	const typeCounts = SERVICE_TYPE_OPTIONS.map((option) => ({
		...option,
		count: applications.filter((service) => service.type === option.value)
			.length,
	})).filter((option) => option.count > 0);

	const toneCounts = TONES.map((entry) => ({ ...entry, count: 0 }));
	for (const service of applications) {
		const entry = toneCounts.find((t) => t.tone === stateOf(service).tone);
		if (entry) entry.count += 1;
	}

	const serverCounts = new Map<
		string,
		{ key: string; name: string; count: number }
	>();
	for (const service of applications) {
		const key = service.serverId || "dokploy-server";
		const entry = serverCounts.get(key) ?? {
			key,
			name: service.serverName || "Dokploy server",
			count: 0,
		};
		entry.count += 1;
		serverCounts.set(key, entry);
	}

	const isOnlyType = (type: string) =>
		selectedTypes.length === 1 && selectedTypes[0] === type;

	if (isLoading) {
		return <EnvironmentSkeleton />;
	}

	if (!currentEnvironment) {
		return (
			<EmptyState
				icon={FolderInput}
				title="Environment not found"
				description="It may have been deleted, or you don't have access to it."
				className="mt-4"
			/>
		);
	}

	return (
		<div>
			<AdvanceBreadcrumb />
			<div className="flex w-full flex-col gap-6">
				<PageHeader
					title={currentEnvironment.project.name}
					description={currentEnvironment.description || undefined}
					actions={
						<div className="flex flex-wrap items-center gap-2">
							<AdvancedEnvironmentSelector
								projectId={projectId}
								currentEnvironmentId={environmentId}
							/>
							{permissions?.member.read && (
								<ProjectAccessDialog
									projectId={projectId}
									projectName={currentEnvironment.project.name}
									trigger={
										<Button variant="outline">
											<Users className="size-4 text-muted-foreground" />
											People
										</Button>
									}
								/>
							)}
							{permissions?.notification.read && (
								<ProjectNotifications projectId={projectId} />
							)}
							{permissions?.deployment.read && (
								<DeployGuardsSheet
									environmentId={environmentId}
									environmentName={currentEnvironment.name}
								/>
							)}
							{(projectPermissions?.projectEnvVars.read ||
								permissions?.environmentEnvVars.read) && (
								<DropdownMenu>
									<DropdownMenuTrigger asChild>
										<Button variant="outline">
											<Variable className="size-4 text-muted-foreground" />
											Variables
											<ChevronDown className="size-4 text-muted-foreground" />
										</Button>
									</DropdownMenuTrigger>
									<DropdownMenuContent align="end" className="w-60">
										<PermissionScope scope={{ projectId }}>
											<ProjectEnvironment projectId={projectId} />
										</PermissionScope>
										<EnvironmentVariables environmentId={environmentId} />
									</DropdownMenuContent>
								</DropdownMenu>
							)}
							{projectPermissions?.service.create && (
								<DropdownMenu>
									<DropdownMenuTrigger asChild>
										<Button>
											<PlusIcon className="h-4 w-4" />
											Create service
										</Button>
									</DropdownMenuTrigger>
									<DropdownMenuContent
										className="w-[200px] space-y-2"
										align="end"
									>
										<DropdownMenuLabel className="text-sm font-normal">
											Actions
										</DropdownMenuLabel>
										<DropdownMenuSeparator />
										<AddApplication
											projectName={projectData?.name}
											environmentId={environmentId}
										/>
										<AddDatabase
											projectName={projectData?.name}
											environmentId={environmentId}
										/>
										<AddCompose
											projectName={projectData?.name}
											environmentId={environmentId}
										/>
										<AddTemplate environmentId={environmentId} />
										<AddFromRepository
											projectId={projectId}
											environmentId={environmentId}
										/>
										<AddAiAssistant
											projectName={projectData?.name}
											environmentId={environmentId}
										/>
										<AddImport
											projectName={projectData?.name}
											environmentId={environmentId}
										/>
									</DropdownMenuContent>
								</DropdownMenu>
							)}
						</div>
					}
				/>
				{!emptyServices && (
					<Bento>
						<Tile
							span={4}
							title="Services by type"
							description={`${applications.length} in this environment`}
							actions={
								selectedTypes.length > 0 ? (
									<Button
										variant="ghost"
										size="sm"
										onClick={() => setSelectedTypes([])}
									>
										Clear
									</Button>
								) : undefined
							}
						>
							<ul className="flex flex-col">
								{typeCounts.map((option) => (
									<SummaryRow
										key={option.value}
										active={selectedTypes.includes(option.value)}
										onClick={() =>
											setSelectedTypes(
												isOnlyType(option.value) ? [] : [option.value],
											)
										}
										leading={
											<option.icon className="size-4 shrink-0 text-muted-foreground" />
										}
										label={option.label}
										count={option.count}
									/>
								))}
							</ul>
						</Tile>
						<Tile
							span={4}
							title="Runtime status"
							description={
								toneCounts.find((t) => t.tone === "running")?.count ===
								applications.length
									? "Everything is running"
									: `${toneCounts.find((t) => t.tone === "running")?.count ?? 0} of ${applications.length} running`
							}
							actions={
								selectedTone !== "all" ? (
									<Button
										variant="ghost"
										size="sm"
										onClick={() => setSelectedTone("all")}
									>
										Clear
									</Button>
								) : undefined
							}
						>
							<div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
								{toneCounts
									.filter((entry) => entry.count > 0)
									.map((entry) => (
										<span
											key={entry.tone}
											className={cn(
												"h-full transition-[width] duration-300",
												entry.dot,
											)}
											style={{
												width: `${(entry.count / Math.max(1, applications.length)) * 100}%`,
											}}
										/>
									))}
							</div>
							<ul className="flex flex-col">
								{toneCounts
									.filter((entry) => entry.count > 0)
									.map((entry) => (
										<SummaryRow
											key={entry.tone}
											active={selectedTone === entry.tone}
											onClick={() =>
												setSelectedTone(
													selectedTone === entry.tone ? "all" : entry.tone,
												)
											}
											leading={
												<span
													className={cn(
														"mx-[5px] size-1.5 shrink-0 rounded-full",
														entry.dot,
													)}
													aria-hidden
												/>
											}
											label={entry.label}
											count={entry.count}
										/>
									))}
							</ul>
						</Tile>
						<Tile
							span={4}
							title="Server distribution"
							description={`${serverCounts.size} ${serverCounts.size === 1 ? "server" : "servers"}`}
							actions={
								selectedServerId !== "all" && selectedServerId !== "" ? (
									<Button
										variant="ghost"
										size="sm"
										onClick={() => setSelectedServerId("all")}
									>
										Clear
									</Button>
								) : undefined
							}
						>
							<ul className="flex flex-col">
								{Array.from(serverCounts.values()).map((server) => (
									<SummaryRow
										key={server.key}
										active={selectedServerId === server.key}
										onClick={() =>
											setSelectedServerId(
												selectedServerId === server.key ? "all" : server.key,
											)
										}
										leading={
											<ServerIcon className="size-4 shrink-0 text-muted-foreground" />
										}
										label={server.name}
										count={server.count}
									/>
								))}
							</ul>
						</Tile>
						{permissions?.deployment.read && (
							<ProjectCiSummary projectId={projectId} />
						)}
						<ProjectWorkflowFinder projectId={projectId} />
					</Bento>
				)}
				<div className="flex flex-col gap-3">
					<>
						<div className="flex flex-wrap items-center gap-2">
							<div className="relative w-full sm:w-72">
								<FocusShortcutInput
									placeholder="Filter services"
									value={searchQuery}
									onChange={(e) => setSearchQuery(e.target.value)}
									className="pl-8"
								/>
								<Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
							</div>
							<Select value={sortBy} onValueChange={setSortBy}>
								<SelectTrigger
									className="w-auto min-w-40"
									aria-label="Sort services"
								>
									<SelectValue placeholder="Sort by" />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="lastDeploy-desc">
										Recently deployed
									</SelectItem>
									<SelectItem value="createdAt-desc">Newest first</SelectItem>
									<SelectItem value="createdAt-asc">Oldest first</SelectItem>
									<SelectItem value="name-asc">Name (A-Z)</SelectItem>
									<SelectItem value="name-desc">Name (Z-A)</SelectItem>
									<SelectItem value="type-asc">Type (A-Z)</SelectItem>
									<SelectItem value="type-desc">Type (Z-A)</SelectItem>
								</SelectContent>
							</Select>
							<Popover open={openCombobox} onOpenChange={setOpenCombobox}>
								<PopoverTrigger asChild>
									<Button
										variant="outline"
										aria-expanded={openCombobox}
										className="min-w-36 justify-between font-normal"
									>
										{selectedTypes.length === 0
											? "All types"
											: `${selectedTypes.length} ${selectedTypes.length === 1 ? "type" : "types"}`}
										<ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
									</Button>
								</PopoverTrigger>
								<PopoverContent className="w-[200px] p-0">
									<Command>
										<CommandInput placeholder="Search type..." />
										<CommandList>
											<CommandEmpty>No type found.</CommandEmpty>
											<CommandGroup>
												{SERVICE_TYPE_OPTIONS.map((type) => (
													<CommandItem
														key={type.value}
														onSelect={() => {
															setSelectedTypes((prev) =>
																prev.includes(type.value)
																	? prev.filter((t) => t !== type.value)
																	: [...prev, type.value],
															);
															setOpenCombobox(false);
														}}
													>
														<div className="flex flex-row">
															<Check
																className={cn(
																	"mr-2 h-4 w-4",
																	selectedTypes.includes(type.value)
																		? "opacity-100"
																		: "opacity-0",
																)}
															/>
															{type.icon && (
																<type.icon className="mr-2 h-4 w-4" />
															)}
															{type.label}
														</div>
													</CommandItem>
												))}
												<CommandItem
													onSelect={() => {
														setSelectedTypes([]);
														setOpenCombobox(false);
													}}
													className="border-t"
												>
													<div className="flex flex-row items-center">
														<X className="mr-2 h-4 w-4" />
														Clear filters
													</div>
												</CommandItem>
											</CommandGroup>
										</CommandList>
									</Command>
								</PopoverContent>
							</Popover>
							<Select
								value={selectedTone}
								onValueChange={(value) =>
									setSelectedTone(value as Tone | "all")
								}
							>
								<SelectTrigger
									className="w-auto min-w-36"
									aria-label="Filter by status"
								>
									<SelectValue placeholder="All statuses" />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="all">All statuses</SelectItem>
									{TONES.map((entry) => (
										<SelectItem key={entry.tone} value={entry.tone}>
											{entry.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							{(availableServers.length > 0 || hasServicesWithoutServer) && (
								<Select
									value={selectedServerId || "all"}
									onValueChange={setSelectedServerId}
								>
									<SelectTrigger
										className="w-auto min-w-36"
										aria-label="Filter by server"
									>
										<SelectValue placeholder="Filter by server" />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="all">All servers</SelectItem>
										{hasServicesWithoutServer && (
											<SelectItem value="dokploy-server">
												<div className="flex items-center gap-2">
													<ServerIcon className="size-4" />
													<span>Dokploy server</span>
												</div>
											</SelectItem>
										)}
										{availableServers.map((server) => (
											<SelectItem key={server.serverId} value={server.serverId}>
												<div className="flex items-center gap-2">
													<ServerIcon className="size-4" />
													<span>{server.serverName}</span>
												</div>
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							)}
						</div>
						<SelectionBar
							selection={selection}
							noun="service"
							busy={isBulkActionLoading}
						>
							{canDeploy && (
								<DialogAction
									title="Start Services"
									description={`Are you sure you want to start ${selectedServices.length} services?`}
									type="default"
									onClick={handleBulkStart}
								>
									<SelectionAction disabled={isBulkActionLoading}>
										<CheckCircle2 className="size-4" />
										Start
									</SelectionAction>
								</DialogAction>
							)}
							{canDeploy && (
								<DialogAction
									title="Deploy Services"
									description={`Are you sure you want to deploy ${selectedServices.length} service${selectedServices.length !== 1 ? "s" : ""}? This will redeploy/restart the selected services.`}
									onClick={handleBulkDeploy}
									type="default"
									disabled={
										selectedServices.length === 0 || isBulkActionLoading
									}
								>
									<SelectionAction disabled={isBulkActionLoading}>
										<Play className="size-4" />
										Deploy
									</SelectionAction>
								</DialogAction>
							)}
							{canMove && (
								<SelectionAction
									disabled={isBulkActionLoading}
									onClick={() => setIsMoveDialogOpen(true)}
								>
									<FolderInput className="size-4" />
									Move
								</SelectionAction>
							)}
							{permissions?.service.delete && (
								<DuplicateProject
									environmentId={environmentId}
									services={applications}
									selectedServiceIds={selectedServices}
								/>
							)}
							{canDeploy && (
								<DialogAction
									title="Stop Services"
									description={`Are you sure you want to stop ${selectedServices.length} services?`}
									type="destructive"
									onClick={handleBulkStop}
								>
									<SelectionAction tone="danger" disabled={isBulkActionLoading}>
										<Ban className="size-4" />
										Stop
									</SelectionAction>
								</DialogAction>
							)}
							{permissions?.service.delete && (
								<DialogAction
									title="Delete Services"
									description={
										<div className="space-y-3">
											<p>
												Are you sure you want to delete{" "}
												{selectedServices.length} services? This action cannot
												be undone.
											</p>
											{selectedServicesWithRunningStatus.length > 0 && (
												<AlertBlock type="warning">
													Warning: {selectedServicesWithRunningStatus.length} of
													the selected services are currently running. Please
													stop these services first before deleting:{" "}
													{selectedServicesWithRunningStatus
														.map((s) => s.name)
														.join(", ")}
												</AlertBlock>
											)}
										</div>
									}
									type="destructive"
									disabled={selectedServicesWithRunningStatus.length > 0}
									onClick={() => setIsBulkDeleteDialogOpen(true)}
								>
									<SelectionAction tone="danger" disabled={isBulkActionLoading}>
										<Trash2 className="size-4" />
										Delete
									</SelectionAction>
								</DialogAction>
							)}
						</SelectionBar>
						<Dialog open={isMoveDialogOpen} onOpenChange={setIsMoveDialogOpen}>
							<DialogContent>
								<DialogHeader>
									<DialogTitle>Move Services</DialogTitle>
									<DialogDescription>
										Select the target project and environment to move{" "}
										{selectedServices.length} services
									</DialogDescription>
								</DialogHeader>
								<div className="flex flex-col gap-4">
									{allProjects?.length === 0 ? (
										<div className="flex flex-col items-center justify-center gap-2 py-4">
											<FolderInput className="h-8 w-8 text-muted-foreground" />
											<p className="text-sm text-muted-foreground text-center">
												No other projects available. Create a new project first
												to move services.
											</p>
										</div>
									) : (
										<>
											{/* Step 1: Select Project */}
											<div className="flex flex-col gap-2">
												<label
													htmlFor="target-project"
													className="text-sm font-medium"
												>
													Target Project
												</label>
												<Select
													value={selectedTargetProject}
													onValueChange={(value) => {
														setSelectedTargetProject(value);
														setSelectedTargetEnvironment(""); // Reset environment when project changes
													}}
												>
													<SelectTrigger>
														<SelectValue placeholder="Select target project" />
													</SelectTrigger>
													<SelectContent>
														{allProjects?.map((project) => (
															<SelectItem
																key={project.projectId}
																value={project.projectId}
															>
																{project.name}
															</SelectItem>
														))}
													</SelectContent>
												</Select>
											</div>

											{/* Step 2: Select Environment (only show if project is selected) */}
											{selectedTargetProject && (
												<div className="flex flex-col gap-2">
													<label
														htmlFor="target-environment"
														className="text-sm font-medium"
													>
														Target Environment
													</label>
													<Select
														value={selectedTargetEnvironment}
														onValueChange={setSelectedTargetEnvironment}
													>
														<SelectTrigger>
															<SelectValue placeholder="Select target environment" />
														</SelectTrigger>
														<SelectContent>
															{selectedProjectEnvironments
																?.filter(
																	(env) => env.environmentId !== environmentId,
																)
																.map((env) => (
																	<SelectItem
																		key={env.environmentId}
																		value={env.environmentId}
																	>
																		{env.name}
																	</SelectItem>
																))}
														</SelectContent>
													</Select>
												</div>
											)}
										</>
									)}
								</div>
								<DialogFooter>
									<Button
										variant="outline"
										onClick={() => {
											setIsMoveDialogOpen(false);
											setSelectedTargetProject("");
											setSelectedTargetEnvironment("");
										}}
									>
										Cancel
									</Button>
									<Button
										onClick={handleBulkMove}
										isLoading={isBulkActionLoading}
										disabled={
											allProjects?.length === 0 ||
											!selectedTargetProject ||
											!selectedTargetEnvironment
										}
									>
										Move Services
									</Button>
								</DialogFooter>
							</DialogContent>
						</Dialog>

						<Dialog
							open={isBulkDeleteDialogOpen}
							onOpenChange={(open) => {
								setIsBulkDeleteDialogOpen(open);
								if (!open) setDeleteVolumes(false);
							}}
						>
							<DialogContent>
								<DialogHeader>
									<DialogTitle>Delete Services</DialogTitle>
									<DialogDescription>
										Are you sure you want to delete {selectedServices.length}{" "}
										service
										{selectedServices.length !== 1 ? "s" : ""}? This action
										cannot be undone.
									</DialogDescription>
								</DialogHeader>

								<div className="space-y-4">
									{/* Show services to be deleted */}
									<div className="max-h-40 overflow-y-auto space-y-2">
										{selectedServices.map((serviceId) => {
											const service = filteredServices.find(
												(s) => s.id === serviceId,
											);
											return service ? (
												<div
													key={serviceId}
													className="flex items-center space-x-2 text-sm"
												>
													<span className="px-2 py-1 text-xs bg-secondary rounded">
														{service.type}
													</span>
													<span>{service.name}</span>
												</div>
											) : null;
										})}
									</div>

									{/* Volume deletion option for compose services */}
									{(() => {
										const servicesWithVolumeSupport = selectedServices.filter(
											(serviceId) => {
												const service = filteredServices.find(
													(s) => s.id === serviceId,
												);
												// Currently only compose services support volume deletion
												return service?.type === "compose";
											},
										);

										if (servicesWithVolumeSupport.length === 0) return null;

										return (
											<div className="space-y-2">
												<div className="flex items-center space-x-2">
													<Checkbox
														id="deleteVolumes"
														checked={deleteVolumes}
														onCheckedChange={(checked) =>
															setDeleteVolumes(checked === true)
														}
													/>
													<label
														htmlFor="deleteVolumes"
														className="text-sm font-medium"
													>
														Delete volumes associated with services
													</label>
												</div>
												<p className="text-xs text-muted-foreground">
													Volume deletion is available for:{" "}
													{servicesWithVolumeSupport.length} compose service
													{servicesWithVolumeSupport.length !== 1 ? "s" : ""}
												</p>
											</div>
										);
									})()}
								</div>

								<DialogFooter>
									<Button
										variant="outline"
										onClick={() => {
											setIsBulkDeleteDialogOpen(false);
											setDeleteVolumes(false); // Reset checkbox
										}}
									>
										Cancel
									</Button>
									<Button
										variant="destructive"
										onClick={() => {
											handleBulkDelete(deleteVolumes);
											setIsBulkDeleteDialogOpen(false);
											setDeleteVolumes(false); // Reset checkbox
										}}
										disabled={isBulkActionLoading}
									>
										Delete Services
									</Button>
								</DialogFooter>
							</DialogContent>
						</Dialog>
						<div className="flex w-full flex-col">
							{emptyServices ? (
								<EmptyState
									icon={FolderInput}
									title="No services yet"
									description={
										projectPermissions?.service.create
											? "Add an application, database or compose stack with Create service."
											: "Services added to this environment show up here."
									}
								/>
							) : filteredServices.length === 0 ? (
								<EmptyState
									icon={SearchX}
									title="No services match"
									description="Try another name, or clear the type, status and server filters."
								/>
							) : (
								<div className="flex w-full flex-col pb-6">
									<div className="flex h-9 items-center gap-4 border-b border-border/60 text-xs font-medium text-muted-foreground">
										<div className="flex min-w-0 flex-1 items-center gap-3">
											{canSelect && (
												<span className="flex size-8 shrink-0 items-center justify-center">
													<Checkbox
														aria-label="Select all services"
														checked={headerCheckState(selection)}
														className="data-[state=checked]:bg-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary/50 data-[state=indeterminate]:text-primary-foreground"
														onCheckedChange={() =>
															selection.allSelected
																? selection.clear()
																: selection.selectAll()
														}
													/>
												</span>
											)}
											<span className="truncate">
												{selectedServices.length > 0
													? `${selectedServices.length} of ${filteredServices.length} selected`
													: "Service"}
											</span>
										</div>
										<span className="w-32 shrink-0">Status</span>
										<span className="hidden w-44 shrink-0 md:block">
											Server
										</span>
										<span className="hidden w-32 shrink-0 text-right md:block">
											Created
										</span>
									</div>
									<div className="flex flex-col">
										{filteredServices?.map((service) => (
											<ContextMenu key={service.id}>
												<ContextMenuTrigger asChild>
													<Link
														to={
															`/dashboard/project/${projectId}/environment/${environmentId}/services/${service.type}/${service.id}` as string
														}
														className="block"
													>
														<div className="group relative flex min-h-14 cursor-pointer items-center gap-4 border-b border-border/60 py-2 transition-colors hover:bg-muted/40">
															<div className="flex min-w-0 flex-1 items-center gap-3">
																<div
																	className="relative flex size-8 shrink-0 items-center justify-center rounded-md bg-muted/60 text-muted-foreground"
																	onClick={(e) =>
																		handleServiceSelect(service.id, e)
																	}
																>
																	<span
																		className={cn(
																			"flex items-center justify-center transition-opacity",
																			selection.isSelected(service.id)
																				? "opacity-0"
																				: canSelect && "group-hover:opacity-0",
																		)}
																	>
																		{service.type === "postgres" && (
																			<PostgresqlIcon className="size-5" />
																		)}
																		{service.type === "redis" && (
																			<RedisIcon className="size-5" />
																		)}
																		{service.type === "mariadb" && (
																			<MariadbIcon className="size-5" />
																		)}
																		{service.type === "mongo" && (
																			<MongodbIcon className="size-5" />
																		)}
																		{service.type === "mysql" && (
																			<MysqlIcon className="size-5" />
																		)}
																		{service.type === "application" &&
																			(service.icon ? (
																				// biome-ignore lint/performance/noImgElement: application icon is data URL
																				<img
																					src={service.icon}
																					alt={service.name}
																					className="size-5 object-contain"
																				/>
																			) : (
																				<GlobeIcon className="size-5" />
																			))}
																		{service.type === "compose" &&
																			(service.icon ? (
																				// biome-ignore lint/performance/noImgElement: compose icon is data URL
																				<img
																					src={service.icon}
																					alt={service.name}
																					className="size-5 object-contain rounded-sm"
																				/>
																			) : (
																				<CircuitBoard className="size-5" />
																			))}
																		{service.type === "libsql" && (
																			<LibsqlIcon className="size-5" />
																		)}
																	</span>
																	{/* The service icon doubles as the select box, so
																		selecting never overlaps the title or a
																		neighbouring card. */}
																	{canSelect && (
																		<span
																			className={cn(
																				"absolute inset-0 flex items-center justify-center transition-opacity",
																				selection.isSelected(service.id)
																					? "opacity-100"
																					: "opacity-0 group-hover:opacity-100",
																			)}
																		>
																			<Checkbox
																				checked={selection.isSelected(
																					service.id,
																				)}
																				aria-label={`Select ${service.name}`}
																				className="data-[state=checked]:bg-primary"
																			/>
																		</span>
																	)}
																</div>
																<div className="min-w-0 flex-1">
																	<div className="flex items-center justify-between gap-2">
																		<span className="truncate text-[13px] font-medium">
																			{service.name}
																		</span>
																	</div>
																	{service.description ? (
																		<p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
																			{service.description}
																		</p>
																	) : (
																		<p className="mt-0.5 text-xs capitalize text-muted-foreground/70">
																			{service.type}
																		</p>
																	)}
																</div>
															</div>
															<div className="flex w-32 shrink-0">
																<StatusPill
																	state={
																		service.appName
																			? liveState(
																					service.appName,
																					service.serverId,
																					service.status,
																				)
																			: storedState(service.status)
																	}
																/>
															</div>
															<span className="hidden w-44 shrink-0 items-center gap-1.5 text-xs text-muted-foreground md:flex">
																<ServerIcon className="size-3 shrink-0" />
																<span className="truncate">
																	{service.serverName || "Dokploy server"}
																</span>
															</span>
															<span className="hidden w-32 shrink-0 whitespace-nowrap text-right text-xs text-muted-foreground md:block">
																<DateTooltip date={service.createdAt} />
															</span>
														</div>
													</Link>
												</ContextMenuTrigger>
												{service.type !== "libsql" &&
													(canDeploy || canDelete) && (
														<ContextMenuContent className="w-48">
															<ContextMenuLabel className="truncate">
																{service.name}
															</ContextMenuLabel>
															<ContextMenuSeparator />
															{canDeploy && (
																<ContextMenuItem
																	className="flex items-center gap-2"
																	onClick={() =>
																		handleServiceAction(service, "start")
																	}
																>
																	<Play className="size-4" />
																	Start
																</ContextMenuItem>
															)}
															{canDeploy && (
																<ContextMenuItem
																	className="flex items-center gap-2"
																	onClick={() =>
																		handleServiceAction(service, "deploy")
																	}
																>
																	<RefreshCw className="size-4" />
																	Deploy
																</ContextMenuItem>
															)}
															{canDeploy && (
																<ContextMenuItem
																	className="flex items-center gap-2 text-orange-500 focus:text-orange-500"
																	onClick={() =>
																		handleServiceAction(service, "stop")
																	}
																>
																	<Ban className="size-4" />
																	Stop
																</ContextMenuItem>
															)}
															{canDelete && (
																<>
																	{canDeploy && <ContextMenuSeparator />}
																	<ContextMenuItem
																		className="flex items-center gap-2 text-red-500 focus:text-red-500"
																		onClick={() => setServiceToDelete(service)}
																	>
																		<Trash2 className="size-4" />
																		Delete
																	</ContextMenuItem>
																</>
															)}
														</ContextMenuContent>
													)}
											</ContextMenu>
										))}
									</div>
								</div>
							)}
						</div>
					</>
				</div>
			</div>

			{/* Single Service Delete Dialog */}
			<Dialog
				open={!!serviceToDelete}
				onOpenChange={(open) => !open && closeServiceDeleteDialog()}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Delete Service</DialogTitle>
						<DialogDescription>
							Are you sure you want to delete{" "}
							<span className="font-semibold">{serviceToDelete?.name}</span>?
							This action cannot be undone.
						</DialogDescription>
					</DialogHeader>
					{serviceToDelete?.type === "compose" && (
						<div className="flex items-center space-x-2">
							<Checkbox
								id="deleteServiceVolumes"
								checked={deleteVolumes}
								onCheckedChange={(checked) =>
									setDeleteVolumes(checked === true)
								}
							/>
							<label
								htmlFor="deleteServiceVolumes"
								className="text-sm font-medium"
							>
								Delete volumes associated with this compose
							</label>
						</div>
					)}
					<DialogFooter>
						<Button variant="outline" onClick={closeServiceDeleteDialog}>
							Cancel
						</Button>
						<Button
							variant="destructive"
							onClick={() => {
								if (serviceToDelete) {
									handleServiceDelete(serviceToDelete, deleteVolumes);
								}
							}}
						>
							Delete
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
