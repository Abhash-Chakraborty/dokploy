"use client";

import { Link, useRouterState } from "@tanstack/react-router";
import type { inferRouterOutputs } from "@trpc/server";
import {
	Activity,
	ArrowLeft,
	BarChartHorizontalBigIcon,
	Bell,
	BlocksIcon,
	BookIcon,
	Bot,
	BotIcon,
	Box,
	Boxes,
	Building2,
	CalendarClock,
	ChartLine,
	ChevronRight,
	ChevronsUpDown,
	ClipboardList,
	Cloud,
	CreditCard,
	DatabaseBackup,
	FileLock,
	FileSearch,
	Folder,
	Forward,
	GalleryVerticalEnd,
	GitBranch,
	Globe,
	HeartHandshake,
	HeartPulse,
	House,
	KeyRound,
	Layers,
	LayoutGrid,
	LifeBuoy,
	Lock,
	LockKeyhole,
	Logs,
	type LucideIcon,
	Network,
	Package,
	Palette,
	Rocket,
	ScrollText,
	Search,
	Server,
	Settings,
	ShieldAlert,
	ShieldCheck,
	SlidersHorizontal,
	SquareTerminal,
	Star,
	Tags,
	Trash2,
	User,
	Users,
	Waypoints,
	Workflow,
} from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { toast } from "sonner";
import type { AppRouter } from "@/server/api/root";
import { DevopsLockIcon } from "~/components/abhash/devops/devops-request";
import {
	InboxList,
	useInbox,
} from "~/components/abhash/notifications/inbox-list";
import { TruncateTooltip } from "~/components/shared/truncate-tooltip";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbSeparator,
} from "~/components/ui/breadcrumb";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "~/components/ui/collapsible";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "~/components/ui/command";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "~/components/ui/popover";
import {
	SIDEBAR_COOKIE_NAME,
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarInput,
	SidebarInset,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
	SidebarProvider,
	SidebarRail,
	SidebarTrigger,
	useSidebar,
} from "~/components/ui/sidebar";
import { authClient } from "~/lib/auth-client";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { DialogAction } from "../shared/dialog-action";
import { Logo } from "../shared/logo";
import { Button } from "../ui/button";
import { TimeBadge } from "../ui/time-badge";
import { HeaderSlotProvider, useHeaderSlotHost } from "./header-slot";
import { UserNav } from "./user-nav";

// Rarely opened, and they pull in the form, billing and markdown libraries:
// fetched after the page is interactive instead of before it.
const ActivityButton = lazy(() =>
	import("../abhash/jobs/activity").then((m) => ({
		default: m.ActivityButton,
	})),
);
const TrialBanner = lazy(() =>
	import("../dashboard/billing/trial-banner").then((m) => ({
		default: m.TrialBanner,
	})),
);
const NoServerBanner = lazy(() =>
	import("../dashboard/billing/no-server-banner").then((m) => ({
		default: m.NoServerBanner,
	})),
);
const AddOrganization = lazy(() =>
	import("../dashboard/organization/handle-organization").then((m) => ({
		default: m.AddOrganization,
	})),
);
const UpdateServerButton = lazy(() =>
	import("./update-server").then((m) => ({ default: m.UpdateServerButton })),
);

// The types of the queries we are going to use
type AuthQueryOutput = inferRouterOutputs<AppRouter>["user"]["get"];
type PermissionsOutput =
	inferRouterOutputs<AppRouter>["user"]["getPermissions"];

// What adminProcedure accepts. Custom roles are not "member" but still get
// refused there, so a role check by exclusion lets them into dead pages.
const isAdmin = (auth?: AuthQueryOutput) =>
	auth?.role === "owner" || auth?.role === "admin";

type EnabledOpts = {
	auth?: AuthQueryOutput;
	permissions?: PermissionsOutput;
	isCloud: boolean;
	/** Holds a grant on at least one server, which shows it read-only. */
	grantedServers?: boolean;
};

type SingleNavItem = {
	isSingle?: true;
	title: string;
	url: string;
	icon?: LucideIcon;
	/** Shown on hover, so a page's purpose is legible without opening it. */
	description?: string;
	isEnabled?: (opts: EnabledOpts) => boolean;
	/** Shows a lock for people who don't hold this DevOps area. */
	devopsArea?: "shell";
};

// NavItem type
// Consists of a single item or a group of items
// If `isSingle` is true or undefined, the item is a single item
// If `isSingle` is false, the item is a group of items
type NavItem =
	| SingleNavItem
	| {
			isSingle: false;
			title: string;
			icon: LucideIcon;
			items: SingleNavItem[];
			isEnabled?: (opts: EnabledOpts) => boolean;
	  };

// ExternalLink type
// Represents an external link item (used for the help section)
type ExternalLink = {
	name: string;
	url: string;
	icon: React.ComponentType<{ className?: string }>;
	isEnabled?: (opts: EnabledOpts) => boolean;
};

// Menu type
// Consists of home, settings, and help items
type Menu = {
	home: NavItem[];
	settings: NavItem[];
	help: ExternalLink[];
};

// Menu items
// Consists of unfiltered home, settings, and help items
// The items are filtered based on the user's role and permissions
// The `isEnabled` function is called to determine if the item should be displayed
const MENU: Menu = {
	home: [
		{
			isSingle: true,
			title: "Home",
			url: "/dashboard/home",
			icon: House,
		},
		{
			isSingle: true,
			title: "Projects",
			url: "/dashboard/projects",
			icon: Folder,
		},
		{
			isSingle: true,
			title: "Deployments",
			url: "/dashboard/deployments",
			icon: Rocket,
			isEnabled: ({ permissions }) => !!permissions?.deployment.read,
		},
		{
			isSingle: true,
			title: "CI",
			url: "/dashboard/ci",
			icon: Workflow,
			isEnabled: ({ permissions }) => !!permissions?.deployment.read,
		},
		{
			isSingle: true,
			title: "Repositories",
			url: "/dashboard/repositories",
			icon: GitBranch,
			isEnabled: ({ permissions }) => !!permissions?.gitProviders.read,
		},
		{
			isSingle: true,
			title: "Backups",
			url: "/dashboard/backups",
			icon: DatabaseBackup,
			isEnabled: ({ isCloud, auth }) => !isCloud && isAdmin(auth),
		},
		{
			isSingle: true,
			title: "Vault",
			url: "/dashboard/vault",
			icon: Lock,
			isEnabled: ({ isCloud }) => !isCloud,
		},
		{
			isSingle: true,
			title: "Schedules",
			url: "/dashboard/schedules",
			icon: CalendarClock,
			// Matches the schedule.read gate the page and router enforce; the
			// previous organization.update gate showed the entry to custom roles
			// that the page then bounced.
			isEnabled: ({ permissions }) => !!permissions?.schedule.read,
		},
		{
			isSingle: true,
			title: "Sandboxes",
			url: "/dashboard/sandboxes",
			icon: Box,
			isEnabled: ({ permissions }) => !!permissions?.sandbox.read,
		},
		{
			isSingle: false,
			title: "Observe",
			icon: ChartLine,
			items: [
				{
					title: "Inventory",
					url: "/dashboard/overview",
					icon: LayoutGrid,
					// Only enabled for users with access to services
					isEnabled: ({ permissions }) => !!permissions?.service.read,
				},
				{
					title: "Monitoring",
					url: "/dashboard/monitoring",
					icon: BarChartHorizontalBigIcon,
					// Only enabled in non-cloud environments (product decision) and if user has monitoring.read and docker.read
					isEnabled: ({ isCloud, permissions }) =>
						!isCloud &&
						!!permissions?.monitoring.read &&
						!!permissions?.docker.read,
				},
				{
					title: "Analytics",
					url: "/dashboard/analytics",
					icon: ChartLine,
					isEnabled: ({ permissions }) => !!permissions?.service.read,
				},
				{
					title: "Logs",
					url: "/dashboard/logs",
					icon: FileSearch,
					isEnabled: ({ permissions }) => !!permissions?.service.read,
				},
				{
					title: "System Health",
					url: "/dashboard/system-health",
					icon: HeartPulse,
					// Most of its probes are owner/admin-only on the server.
					isEnabled: ({ isCloud, auth }) => !isCloud && isAdmin(auth),
				},
				{
					title: "Requests",
					url: "/dashboard/requests",
					icon: Forward,
					// Every call behind the page is owner/admin-only.
					isEnabled: ({ auth, isCloud }) => !isCloud && isAdmin(auth),
				},
			],
		},
		{
			isSingle: false,
			title: "Infrastructure",
			icon: BlocksIcon,
			items: [
				{
					title: "Servers",
					url: "/dashboard/servers",
					icon: Server,
					isEnabled: ({ permissions, grantedServers }) =>
						!!permissions?.server.read || !!grantedServers,
				},
				{
					title: "Docker",
					url: "/dashboard/docker",
					icon: BlocksIcon,
					// Only enabled for users with access to Docker
					isEnabled: ({ permissions }) => !!permissions?.docker.read,
				},
				{
					title: "Traefik File System",
					url: "/dashboard/traefik",
					icon: GalleryVerticalEnd,
					// Only enabled for users with access to Traefik files
					isEnabled: ({ permissions }) => !!permissions?.traefikFiles.read,
				},
				{
					title: "Network",
					url: "/dashboard/network",
					icon: Network,
					isEnabled: ({ auth, isCloud }) =>
						!isCloud && (auth?.role === "owner" || auth?.role === "admin"),
				},
				{
					title: "Terminal",
					url: "/dashboard/terminals",
					icon: SquareTerminal,
					// Same permission the terminal WebSocket enforces.
					isEnabled: ({ permissions }) => !!permissions?.server.terminal,
					devopsArea: "shell",
				},
			],
		},
		{
			isSingle: true,
			title: "Settings",
			url: "/dashboard/settings/profile",
			description: "Your name, avatar and password.",
			icon: Settings,
		},
	],
	settings: [
		{
			isSingle: false,
			title: "Account",
			icon: User,
			items: [
				{ title: "Profile", url: "/dashboard/settings/profile", icon: User },
				{
					title: "Security",
					url: "/dashboard/settings/devices",
					description: "Active sessions, two-factor and passkeys.",
					icon: ShieldCheck,
				},
			],
		},
		{
			isSingle: false,
			title: "Organization",
			icon: Building2,
			items: [
				{
					title: "Members & access",
					url: "/dashboard/settings/users",
					description: "Invite people and choose what each role may do.",
					icon: Users,
					isEnabled: ({ permissions }) => !!permissions?.member.read,
				},
				{
					title: "Authentication",
					url: "/dashboard/settings/authentication",
					description: "Which sign-in methods are allowed, and single sign-on.",
					icon: LockKeyhole,
					isEnabled: ({ auth, isCloud }) =>
						!!(auth?.role === "owner" || auth?.role === "admin") && !isCloud,
				},
				{
					title: "Agents",
					url: "/dashboard/settings/agents",
					description:
						"Connect AI tools and scripts with your own keys. Admins also manage service accounts.",
					icon: Bot,
					isEnabled: ({ isCloud, auth, permissions }) =>
						!isCloud && (isAdmin(auth) || !!permissions?.api.read),
				},
				{
					title: "DevOps access",
					url: "/dashboard/settings/devops",
					description:
						"Ask for, or grant, access to terminals, network rules and platform settings.",
					icon: ShieldCheck,
					// Members ask for access here, so everyone sees the page.
					isEnabled: ({ isCloud }) => !isCloud,
				},
				{
					title: "Audit log",
					url: "/dashboard/settings/audit-logs",
					description: "Who changed what, and when.",
					icon: ClipboardList,
					isEnabled: ({ permissions }) => !!permissions?.auditLog.read,
				},
				{
					title: "Whitelabeling",
					url: "/dashboard/settings/whitelabeling",
					description: "Your own name, logo and colours on this dashboard.",
					icon: Palette,
					isEnabled: ({ auth, isCloud }) =>
						!!(auth?.role === "owner" && !isCloud),
				},
				{
					title: "Billing",
					url: "/dashboard/settings/billing",
					description: "Plan and payment method.",
					icon: CreditCard,
					isEnabled: ({ auth, isCloud }) =>
						!!(auth?.role === "owner" && isCloud),
				},
			],
		},
		{
			isSingle: false,
			title: "Platform",
			icon: Server,
			items: [
				{
					title: "Dokploy server",
					url: "/dashboard/settings/server",
					description:
						"Health, disk and resource use of the machine running Dokploy.",
					icon: Activity,
					isEnabled: ({ permissions, isCloud }) =>
						!!(permissions?.organization.update && !isCloud),
				},
				{
					title: "Defaults",
					url: "/dashboard/settings/defaults",
					description:
						"Images, refresh rates and timeouts Dokploy uses when you don't pick one.",
					icon: SlidersHorizontal,
					isEnabled: ({ auth, isCloud }) =>
						!isCloud && (auth?.role === "owner" || auth?.role === "admin"),
				},
				{
					title: "Builds",
					url: "/dashboard/settings/deployments",
					description: "Build concurrency and the queue of running builds.",
					icon: Boxes,
					// Host roles and concurrency are owner/admin-only on the server.
					isEnabled: ({ auth, isCloud }) => !isCloud && isAdmin(auth),
				},
				{
					title: "Recovery",
					url: "/dashboard/settings/recovery",
					description:
						"A master key that brings this Dokploy back on a new server.",
					icon: LifeBuoy,
					isEnabled: ({ auth, isCloud }) =>
						!isCloud && (auth?.role === "owner" || auth?.role === "admin"),
				},
				{
					title: "Security",
					url: "/dashboard/settings/security",
					description:
						"Leaked keys, risky workflows and post-quantum readiness.",
					icon: ShieldAlert,
					isEnabled: ({ auth, isCloud }) =>
						!isCloud && (auth?.role === "owner" || auth?.role === "admin"),
				},
				{
					title: "Ansible",
					url: "/dashboard/settings/ansible",
					description: "Playbooks that set up and patch your servers.",
					icon: ScrollText,
					isEnabled: ({ isCloud, auth }) => !isCloud && isAdmin(auth),
				},
				{
					title: "Firewall",
					url: "/dashboard/settings/firewall",
					description: "Rules applied to your servers, and drift from them.",
					icon: ShieldCheck,
					isEnabled: ({ isCloud, auth }) => !isCloud && isAdmin(auth),
				},
				{
					title: "Secure network",
					url: "/dashboard/settings/secure-network",
					description: "One private mesh network across your servers.",
					icon: Network,
					isEnabled: ({ isCloud, auth }) => !isCloud && isAdmin(auth),
				},
			],
		},
		{
			isSingle: false,
			title: "Networking",
			icon: Globe,
			items: [
				{
					title: "Tunnels",
					url: "/dashboard/settings/tunnels",
					description:
						"Reach a host with no public IP through Cloudflare's edge.",
					icon: Cloud,
					isEnabled: ({ auth }) =>
						auth?.role === "owner" || auth?.role === "admin",
				},
				{
					title: "Certificates",
					url: "/dashboard/settings/certificates",
					description: "TLS certificates Traefik serves for your domains.",
					icon: FileLock,
					isEnabled: ({ permissions }) => !!permissions?.certificate.read,
				},
				{
					title: "DNS providers",
					url: "/dashboard/settings/dns",
					description:
						"Let Dokploy create a domain's DNS record instead of you.",
					icon: Globe,
					isEnabled: ({ permissions }) => !!permissions?.dnsProvider.read,
				},
				{
					title: "Middlewares",
					url: "/dashboard/settings/middlewares",
					description:
						"Rate limits, allowlists and passwords in front of your domains, per project or everywhere.",
					icon: Layers,
					isEnabled: ({ auth }) =>
						auth?.role === "owner" || auth?.role === "admin",
				},
			],
		},
		{
			isSingle: false,
			title: "Sources & Secrets",
			icon: KeyRound,
			items: [
				{
					title: "Git providers",
					url: "/dashboard/settings/git-providers",
					description: "GitHub, GitLab and others Dokploy deploys from.",
					icon: GitBranch,
					isEnabled: ({ permissions }) => !!permissions?.gitProviders.read,
				},
				{
					title: "Registries",
					url: "/dashboard/settings/registry",
					description: "Container registries to pull from and push to.",
					icon: Package,
					isEnabled: ({ permissions }) => !!permissions?.registry.read,
				},
				{
					title: "SSH keys",
					url: "/dashboard/settings/ssh-keys",
					description: "Keys used to reach your servers.",
					icon: KeyRound,
					isEnabled: ({ permissions }) => !!permissions?.sshKeys.read,
				},
			],
		},
		{
			isSingle: false,
			title: "Integrations",
			icon: Waypoints,
			items: [
				{
					title: "Databases and services",
					url: "/dashboard/settings/engines",
					description: "Run more database and service types as managed stacks.",
					icon: Boxes,
					isEnabled: ({ isCloud, auth }) => !isCloud && isAdmin(auth),
				},
				{
					title: "Notifications",
					url: "/dashboard/settings/notifications",
					description:
						"Where Dokploy sends alerts, and the SMTP used for invitations.",
					icon: Bell,
					isEnabled: ({ permissions }) => !!permissions?.notification.read,
				},
				{
					title: "Log drains",
					url: "/dashboard/settings/log-drains",
					description: "Ship container logs off the host before they are lost.",
					icon: Waypoints,
					isEnabled: ({ auth }) =>
						auth?.role === "owner" || auth?.role === "admin",
				},
				{
					title: "Logs & Metrics",
					url: "/dashboard/settings/logs-and-metrics",
					description:
						"Send logs and metrics to an external observability provider.",
					icon: Logs,
					isEnabled: ({ permissions }) => !!permissions?.telemetryProvider.read,
				},
				{
					title: "AI provider",
					url: "/dashboard/settings/ai",
					description: "The model provider and key used by the assistant.",
					icon: BotIcon,
					isEnabled: ({ permissions }) =>
						!!(
							permissions?.ai.read ||
							permissions?.ai.create ||
							permissions?.ai.update ||
							permissions?.ai.delete
						),
				},
				{
					title: "Tags",
					url: "/dashboard/settings/tags",
					description: "Labels for grouping projects and services.",
					icon: Tags,
					isEnabled: ({ permissions }) => !!permissions?.tag.read,
				},
			],
		},
	],

	help: [
		{
			name: "Documentation",
			url: "https://docs.dokploy.com/docs/core",
			icon: BookIcon,
		},
		{
			name: "Support",
			url: "https://github.com/Abhash-Chakraborty/dokploy/issues",
			icon: HeartHandshake,
		},
	],
} as const;

/**
 * Creates a menu based on the current user's role and permissions
 * @returns a menu object with the home, settings, and help items
 */
export function createMenuForAuthUser(opts: {
	auth?: AuthQueryOutput;
	permissions?: PermissionsOutput;
	isCloud: boolean;
	grantedServers?: boolean;
	whitelabeling?: {
		docsUrl?: string | null;
		supportUrl?: string | null;
	} | null;
}): Menu {
	const filterEnabled = <
		T extends {
			isEnabled?: (o: EnabledOpts) => boolean;
		},
	>(
		items: readonly T[],
	): T[] =>
		items.filter((item) =>
			!item.isEnabled
				? true
				: item.isEnabled({
						auth: opts.auth,
						permissions: opts.permissions,
						isCloud: opts.isCloud,
						grantedServers: opts.grantedServers,
					}),
		) as T[];
	const filterNavigation = (items: readonly NavItem[]): NavItem[] =>
		filterEnabled(items).reduce<NavItem[]>((result, item) => {
			if (item.isSingle !== false) {
				result.push(item);
				return result;
			}
			const enabledItems = filterEnabled(item.items);
			if (enabledItems.length) result.push({ ...item, items: enabledItems });
			return result;
		}, []);

	// Apply whitelabeling URL overrides to help items
	const helpItems = filterEnabled(MENU.help).map((item) => {
		if (opts.whitelabeling?.docsUrl && item.name === "Documentation") {
			return { ...item, url: opts.whitelabeling.docsUrl };
		}
		if (opts.whitelabeling?.supportUrl && item.name === "Support") {
			return { ...item, url: opts.whitelabeling.supportUrl };
		}
		return item;
	});

	return {
		home: filterNavigation(MENU.home),
		settings: filterNavigation(MENU.settings),
		help: helpItems,
	};
}

/**
 * Determines if an item url is active based on the current pathname
 * @returns true if the item url is active, false otherwise
 */
function isActiveRoute(opts: {
	/** The url of the item. Usually obtained from `item.url` */
	itemUrl: string;
	/** The current pathname. Usually obtained from the router state */
	pathname: string;
}): boolean {
	const normalizedItemUrl = opts.itemUrl?.replace("/projects", "/project");
	const normalizedPathname = opts.pathname?.replace("/projects", "/project");

	if (!normalizedPathname) return false;

	if (normalizedPathname === normalizedItemUrl) return true;

	if (normalizedPathname.startsWith(normalizedItemUrl)) {
		const nextChar = normalizedPathname.charAt(normalizedItemUrl.length);
		return nextChar === "/";
	}

	return false;
}

/**
 * Finds the active nav item based on the current pathname
 * @returns the active nav item with `SingleNavItem` type or undefined if none is active
 */
function findActiveNavItem(
	navItems: NavItem[],
	pathname: string,
): SingleNavItem | undefined {
	const found = navItems.find((item) =>
		item.isSingle !== false
			? // The current item is single, so check if the item url is active
				isActiveRoute({ itemUrl: item.url, pathname })
			: // The current item is not single, so check if any of the sub items are active
				item.items.some((item) =>
					isActiveRoute({ itemUrl: item.url, pathname }),
				),
	);

	if (found?.isSingle !== false) {
		// The found item is single, so return it
		return found;
	}

	// The found item is not single, so find the active sub item
	return found?.items.find((item) =>
		isActiveRoute({ itemUrl: item.url, pathname }),
	);
}

interface Props {
	children: React.ReactNode;
	/** Docked beside the page, such as the assistant; it takes room from the main area. */
	aside?: React.ReactNode;
}

// Tabs inside a service live in the search string, so only a new path replays the entry fade.
const pageKey = (pathname: string) => pathname.replace(/\/$/, "");

function LogoWrapper() {
	return <SidebarLogo />;
}

function SidebarLogo() {
	const { state } = useSidebar();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: user } = api.user.get.useQuery();
	const { data: session } = api.user.session.useQuery();
	const {
		data: organizations,
		refetch,
		isLoading,
	} = api.organization.all.useQuery();
	const { mutateAsync: deleteOrganization, isPending: isRemoving } =
		api.organization.delete.useMutation();
	const { mutateAsync: setDefaultOrganization, isPending: isSettingDefault } =
		api.organization.setDefault.useMutation();
	const { isMobile } = useSidebar();
	const isCollapsed = state === "collapsed" && !isMobile;
	const { data: activeOrganization } = api.organization.active.useQuery();

	const { data: invitations, refetch: refetchInvitations } =
		api.user.getInvitations.useQuery();
	const { data: ownershipTransfer } = api.ownershipTransfer.incoming.useQuery(
		undefined,
		{ enabled: isCloud === false },
	);
	const pendingCount = (invitations?.length ?? 0) + (ownershipTransfer ? 1 : 0);
	const { data: inbox } = useInbox();
	const bellCount = pendingCount + (inbox?.unread ?? 0);

	const [_activeTeam, setActiveTeam] = useState<
		typeof activeOrganization | null
	>(null);
	const [organizationSelectorOpen, setOrganizationSelectorOpen] =
		useState(false);

	useEffect(() => {
		if (activeOrganization) {
			setActiveTeam(activeOrganization);
		}
	}, [activeOrganization]);

	return (
		<>
			{isLoading ? (
				<div className="flex h-9 items-center gap-2 px-2">
					<div className="size-6 shrink-0 animate-pulse rounded-md bg-muted" />
					<div className="h-3 w-24 animate-pulse rounded bg-muted group-data-[collapsible=icon]:hidden" />
				</div>
			) : (
				<SidebarMenu
					className={cn(
						"flex gap-2",
						isCollapsed
							? "flex-col items-center gap-1"
							: "flex-row justify-between items-center",
					)}
				>
					{/* Organization Logo and Selector */}
					<SidebarMenuItem
						className={cn(
							"w-full min-w-0",
							isCollapsed && "flex justify-center",
						)}
					>
						<Popover
							open={organizationSelectorOpen}
							onOpenChange={setOrganizationSelectorOpen}
						>
							<PopoverTrigger asChild>
								<SidebarMenuButton
									size="sm"
									className={cn(
										"data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground",
										"h-9",
										isCollapsed && "mx-auto size-8 justify-center p-0",
									)}
								>
									<div
										className={cn(
											"flex min-w-0 flex-1 items-center gap-2",
											isCollapsed && "justify-center",
										)}
									>
										<div
											className={cn(
												"flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md bg-background ring-1 ring-border",
											)}
										>
											<Logo
												className="h-auto max-h-full w-auto max-w-full object-contain transition-transform duration-200"
												logoUrl={activeOrganization?.logo || undefined}
											/>
										</div>
										<div
											className={cn(
												"flex flex-col items-start min-w-0 flex-1",
												isCollapsed && "hidden",
											)}
										>
											<div className="flex items-center gap-1.5 min-w-0 w-full">
												<TruncateTooltip
													text={
														activeOrganization?.name ?? "Select Organization"
													}
													className="text-sm font-medium"
												/>
											</div>
										</div>
									</div>
									<ChevronsUpDown
										className={cn("ml-auto shrink-0", isCollapsed && "hidden")}
									/>
								</SidebarMenuButton>
							</PopoverTrigger>
							<PopoverContent
								className="w-96 p-0"
								align="start"
								side={isMobile ? "bottom" : "right"}
								sideOffset={4}
							>
								<Command>
									<CommandInput
										placeholder="Search organizations..."
										className="h-9"
									/>
									<CommandList className="max-h-[min(60vh,24rem)]">
										<CommandEmpty>No organizations found.</CommandEmpty>
										<CommandGroup heading="Organizations">
											{organizations?.map((org) => {
												const isDefault = org.members?.[0]?.isDefault ?? false;
												return (
													<CommandItem
														key={org.id}
														value={org.name}
														onSelect={async () => {
															setOrganizationSelectorOpen(false);
															await authClient.organization.setActive({
																organizationId: org.id,
															});
															window.location.reload();
														}}
														className="flex items-center justify-between gap-1"
													>
														<div className="flex min-w-0 flex-1 items-center gap-2">
															<div className="flex size-6 shrink-0 items-center justify-center rounded-sm border">
																<Logo
																	className={cn(
																		"transition-all",
																		state === "collapsed" ? "size-4" : "size-5",
																	)}
																	logoUrl={org.logo ?? undefined}
																/>
															</div>
															<span className="truncate">{org.name}</span>
														</div>

														<div
															className="flex shrink-0 items-center gap-2"
															onClick={(e) => e.stopPropagation()}
															onKeyDown={(e) => e.stopPropagation()}
														>
															<Button
																variant="ghost"
																size="icon"
																className={cn(
																	"group",
																	isDefault
																		? "hover:bg-yellow-500/10"
																		: "hover:bg-blue-500/10",
																)}
																isLoading={isSettingDefault && !isDefault}
																disabled={isDefault}
																onClick={async (e) => {
																	if (isDefault) return;
																	e.stopPropagation();
																	await setDefaultOrganization({
																		organizationId: org.id,
																	})
																		.then(() => {
																			refetch();
																			toast.success(
																				"Default organization updated",
																			);
																		})
																		.catch((error) => {
																			toast.error(
																				error?.message ||
																					"Error setting default organization",
																			);
																		});
																}}
																title={
																	isDefault
																		? "Default organization"
																		: "Set as default"
																}
															>
																{isDefault ? (
																	<Star
																		fill="#eab308"
																		stroke="#eab308"
																		className="size-4 text-yellow-500"
																	/>
																) : (
																	<Star
																		fill="none"
																		stroke="currentColor"
																		className="size-4 text-gray-400 group-hover:text-blue-500 transition-colors"
																	/>
																)}
															</Button>
															{org.ownerId === session?.user?.id && (
																<>
																	<Suspense>
																		<AddOrganization organizationId={org.id} />
																	</Suspense>
																	<DialogAction
																		title="Delete Organization"
																		description="Are you sure you want to delete this organization?"
																		type="destructive"
																		onClick={async () => {
																			await deleteOrganization({
																				organizationId: org.id,
																			})
																				.then(() => {
																					refetch();
																					toast.success(
																						"Organization deleted successfully",
																					);
																				})
																				.catch((error) => {
																					toast.error(
																						error?.message ||
																							"Error deleting organization",
																					);
																				});
																		}}
																	>
																		<Button
																			variant="ghost"
																			size="icon"
																			className="group hover:bg-red-500/10"
																			isLoading={isRemoving}
																		>
																			<Trash2 className="size-4 text-primary group-hover:text-red-500" />
																		</Button>
																	</DialogAction>
																</>
															)}
														</div>
													</CommandItem>
												);
											})}
										</CommandGroup>
									</CommandList>
									{(isCloud || user?.isInstanceOwner) && (
										<div className="border-t p-1">
											<Suspense>
												<AddOrganization />
											</Suspense>
										</div>
									)}
								</Command>
							</PopoverContent>
						</Popover>
					</SidebarMenuItem>

					{/* Notification Bell */}
					<SidebarMenuItem className={cn(isCollapsed && "flex justify-center")}>
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button
									variant="ghost"
									size="icon"
									aria-label={
										bellCount > 0
											? `Notifications (${bellCount} new)`
											: "Notifications"
									}
									className={cn(
										"relative",
										isCollapsed && "h-8 w-8 p-1.5 mx-auto",
									)}
								>
									<Bell className="size-4" />
									{bellCount > 0 && (
										<span className="absolute top-0 right-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium text-primary-foreground tabular-nums">
											{bellCount > 99 ? "99+" : bellCount}
										</span>
									)}
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent
								align="start"
								side={"right"}
								className="max-h-[75dvh] w-96 max-w-[calc(100vw-2rem)] overflow-y-auto"
							>
								<InboxList />
								{pendingCount > 0 && (
									<DropdownMenuLabel>Invitations</DropdownMenuLabel>
								)}
								<div className="flex flex-col gap-2">
									{ownershipTransfer && (
										<DropdownMenuItem
											asChild
											className="flex flex-col items-start gap-1 p-3"
										>
											<Link to="/ownership-transfer">
												<div className="font-medium">
													Instance ownership transfer
												</div>
												<div className="text-xs text-muted-foreground break-words">
													From: {ownershipTransfer.fromUser.email}
												</div>
												<div className="text-xs text-muted-foreground">
													Expires:{" "}
													{new Date(
														ownershipTransfer.expiresAt,
													).toLocaleString()}
												</div>
											</Link>
										</DropdownMenuItem>
									)}
									{invitations && invitations.length > 0
										? invitations.map((invitation) => (
												<div
													key={invitation.id}
													className="flex flex-col gap-2"
												>
													<DropdownMenuItem
														className="flex flex-col items-start gap-1 p-3"
														onSelect={(e) => e.preventDefault()}
													>
														<div className="font-medium">
															{invitation?.organization?.name}
														</div>
														<div className="text-xs text-muted-foreground">
															Expires:{" "}
															{new Date(invitation.expiresAt).toLocaleString()}
														</div>
														<div className="text-xs text-muted-foreground">
															Role: {invitation.role}
														</div>
													</DropdownMenuItem>
													<DialogAction
														title="Accept the invitation?"
														description="Are you sure you want to accept this invitation?"
														type="default"
														onClick={async () => {
															const { error } =
																await authClient.organization.acceptInvitation({
																	invitationId: invitation.id,
																});

															if (error) {
																toast.error(
																	error.message || "Error accepting invitation",
																);
															} else {
																toast.success(
																	"Invitation accepted successfully",
																);
																await refetchInvitations();
																await refetch();
															}
														}}
													>
														<Button
															size="sm"
															variant="secondary"
															className="mx-3 mb-1 self-start"
														>
															Accept invitation
														</Button>
													</DialogAction>
												</div>
											))
										: null}
								</div>
							</DropdownMenuContent>
						</DropdownMenu>
					</SidebarMenuItem>
				</SidebarMenu>
			)}
		</>
	);
}

function MobileCloser() {
	const routeKey = useRouterState({
		select: (s) => (s.resolvedLocation ?? s.location).href,
	});
	const { setOpenMobile, isMobile } = useSidebar();

	useEffect(() => {
		if (isMobile) {
			setOpenMobile(false);
		}
	}, [routeKey, isMobile, setOpenMobile]);

	return null;
}

type SettingsNavGroup = { title: string; items: SingleNavItem[] };

const agentId = (title: string) =>
	`nav:${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

function NavEntry({ item, pathname }: { item: NavItem; pathname: string }) {
	if (item.isSingle !== false) {
		const isActive = isActiveRoute({ itemUrl: item.url, pathname });
		return (
			<SidebarMenuItem>
				<SidebarMenuButton asChild tooltip={item.title} isActive={isActive}>
					<Link to={item.url} data-agent-id={agentId(item.title)}>
						{item.icon && <item.icon />}
						<span>{item.title}</span>
						{item.devopsArea && <DevopsLockIcon area={item.devopsArea} />}
					</Link>
				</SidebarMenuButton>
			</SidebarMenuItem>
		);
	}
	const isActive = item.items.some((sub) =>
		isActiveRoute({ itemUrl: sub.url, pathname }),
	);
	return (
		<Collapsible asChild defaultOpen={isActive} className="group/collapsible">
			<SidebarMenuItem>
				<CollapsibleTrigger asChild>
					<SidebarMenuButton
						tooltip={item.title}
						data-agent-id={agentId(item.title)}
					>
						<item.icon />
						<span>{item.title}</span>
						<ChevronRight className="ml-auto text-muted-foreground transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
					</SidebarMenuButton>
				</CollapsibleTrigger>
				<CollapsibleContent>
					<SidebarMenuSub>
						{item.items.map((sub) => (
							<SidebarMenuSubItem key={sub.title}>
								<SidebarMenuSubButton
									asChild
									isActive={isActiveRoute({ itemUrl: sub.url, pathname })}
								>
									<Link
										to={sub.url}
										title={sub.description}
										data-agent-id={agentId(sub.title)}
									>
										<span>{sub.title}</span>
										{sub.devopsArea && <DevopsLockIcon area={sub.devopsArea} />}
									</Link>
								</SidebarMenuSubButton>
							</SidebarMenuSubItem>
						))}
					</SidebarMenuSub>
				</CollapsibleContent>
			</SidebarMenuItem>
		</Collapsible>
	);
}

// Remembered so "Back" returns to the page settings were opened from.
let lastPageOutsideSettings = "/dashboard/home";

/** The sidebar's settings mode: replaces the main menu instead of nesting a second one. */
function SettingsSidebarNav({
	groups,
	pathname,
}: {
	groups: SettingsNavGroup[];
	pathname: string;
}) {
	const [query, setQuery] = useState("");
	const q = query.trim().toLowerCase();
	const filtered = q
		? groups
				.map((group) => ({
					...group,
					items: group.items.filter((item) =>
						`${group.title} ${item.title} ${item.description ?? ""}`
							.toLowerCase()
							.includes(q),
					),
				}))
				.filter((group) => group.items.length > 0)
		: groups;

	return (
		<>
			<SidebarGroup className="gap-2 pb-0">
				<SidebarMenu>
					<SidebarMenuItem>
						<SidebarMenuButton asChild tooltip="Back">
							<Link to={lastPageOutsideSettings}>
								<ArrowLeft />
								<span>Back</span>
							</Link>
						</SidebarMenuButton>
					</SidebarMenuItem>
				</SidebarMenu>
				<div className="relative group-data-[collapsible=icon]:hidden">
					<Search className="pointer-events-none absolute top-1/2 left-2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<SidebarInput
						aria-label="Search settings"
						placeholder="Search settings"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						className="pl-7"
					/>
				</div>
			</SidebarGroup>
			{filtered.map((group) => (
				<SidebarGroup key={group.title} className="py-1">
					<SidebarGroupLabel>{group.title}</SidebarGroupLabel>
					<SidebarMenu>
						{group.items.map((item) => (
							<SidebarMenuItem key={item.url}>
								<SidebarMenuButton
									asChild
									tooltip={item.title}
									isActive={isActiveRoute({ itemUrl: item.url, pathname })}
								>
									<Link to={item.url} title={item.description}>
										{item.icon && <item.icon />}
										<span>{item.title}</span>
									</Link>
								</SidebarMenuButton>
							</SidebarMenuItem>
						))}
					</SidebarMenu>
				</SidebarGroup>
			))}
			{filtered.length === 0 && (
				<p className="px-4 py-2 text-[13px] text-muted-foreground">
					Nothing matches “{query}”.
				</p>
			)}
		</>
	);
}

export default function Page({ children, aside }: Props) {
	const [defaultOpen, setDefaultOpen] = useState<boolean | undefined>(
		undefined,
	);
	const [isLoaded, setIsLoaded] = useState(false);

	useEffect(() => {
		const cookieValue = document.cookie
			.split("; ")
			.find((row) => row.startsWith(`${SIDEBAR_COOKIE_NAME}=`))
			?.split("=")[1];

		setDefaultOpen(cookieValue === undefined ? true : cookieValue === "true");
		setIsLoaded(true);
	}, []);

	const pathname = useRouterState({
		select: (s) => (s.resolvedLocation ?? s.location).pathname,
	});
	const { data: auth } = api.user.get.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery();
	const { data: whitelabeling } = api.whitelabeling.get.useQuery(undefined, {
		staleTime: 5 * 60 * 1000,
		refetchOnWindowFocus: false,
	});

	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: grantedServers } = api.server.granted.useQuery(undefined, {
		enabled: !!permissions && !permissions.server.read,
		staleTime: 60_000,
	});

	const { home: filteredHome, settings: filteredSettings } =
		createMenuForAuthUser({
			auth,
			permissions,
			isCloud: !!isCloud,
			grantedServers: !!grantedServers?.length,
			whitelabeling,
		});

	// Settings first: the home menu's "Settings" entry also points at a
	// settings page and would otherwise win.
	const activeItem = findActiveNavItem(
		[...filteredSettings, ...filteredHome],
		pathname,
	);
	// The sidebar never swaps: service sections are tabs on the service page,
	// and settings sections are listed inside the settings pages.
	const visibleNavigation = filteredHome;
	const headerSlot = useHeaderSlotHost();
	const settingsGroups: SettingsNavGroup[] = filteredSettings.map((item) =>
		item.isSingle === false
			? { title: item.title, items: item.items }
			: { title: item.title, items: [item] },
	);
	const isSettings = settingsGroups.some((group) =>
		group.items.some((item) => isActiveRoute({ itemUrl: item.url, pathname })),
	);
	if (!isSettings && pathname) lastPageOutsideSettings = pathname;

	if (!isLoaded) {
		return <div className="w-full h-screen bg-background" />;
	}

	return (
		<SidebarProvider
			defaultOpen={defaultOpen}
			open={defaultOpen}
			onOpenChange={(open) => {
				setDefaultOpen(open);

				// biome-ignore lint/suspicious/noDocumentCookie: this sets the cookie to keep the sidebar state.
				document.cookie = `${SIDEBAR_COOKIE_NAME}=${open}`;
			}}
			style={
				{
					"--sidebar-width": "15rem",
					"--sidebar-width-mobile": "17rem",
				} as React.CSSProperties
			}
		>
			<MobileCloser />
			<Sidebar collapsible="icon" variant="sidebar">
				<SidebarHeader className="min-h-12 justify-center py-0 group-data-[collapsible=icon]:py-2">
					<LogoWrapper />
				</SidebarHeader>
				<SidebarContent>
					{isSettings ? (
						<SettingsSidebarNav groups={settingsGroups} pathname={pathname} />
					) : (
						<SidebarGroup>
							<SidebarMenu>
								{visibleNavigation.map((item) => (
									<NavEntry key={item.title} item={item} pathname={pathname} />
								))}
							</SidebarMenu>
						</SidebarGroup>
					)}
				</SidebarContent>
				<SidebarFooter className="gap-1">
					<SidebarMenu className="gap-0.5">
						<Suspense>
							{!isCloud && permissions?.organization.update && (
								<SidebarMenuItem>
									<UpdateServerButton />
								</SidebarMenuItem>
							)}
							{!isCloud && (
								<SidebarMenuItem>
									<ActivityButton />
								</SidebarMenuItem>
							)}
						</Suspense>
						<SidebarMenuItem>
							<UserNav />
						</SidebarMenuItem>
					</SidebarMenu>
					{whitelabeling?.footerText && (
						<div className="truncate px-2 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
							{whitelabeling.footerText}
						</div>
					)}
				</SidebarFooter>
				<SidebarRail />
			</Sidebar>
			<SidebarInset>
				{isCloud === true && (
					<Suspense>
						<TrialBanner />
						<NoServerBanner />
					</Suspense>
				)}
				<HeaderSlotProvider value={headerSlot.value}>
					<header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-3 bg-background/85 px-4 backdrop-blur-sm sm:px-6">
						<SidebarTrigger className="-ml-1.5 text-muted-foreground" />
						<span aria-hidden className="h-4 w-px shrink-0 bg-border" />
						<div
							ref={headerSlot.setTarget}
							className={cn(
								"min-w-0 flex-1 items-center",
								headerSlot.claimed ? "flex" : "hidden",
							)}
						/>
						{!headerSlot.claimed && (
							<Breadcrumb className="min-w-0 flex-1">
								<BreadcrumbList className="flex-nowrap text-[13px]">
									{isSettings && (
										<>
											<BreadcrumbItem>
												<BreadcrumbLink asChild>
													<Link to="/dashboard/settings/profile">Settings</Link>
												</BreadcrumbLink>
											</BreadcrumbItem>
											<BreadcrumbSeparator />
										</>
									)}
									<BreadcrumbItem>
										<BreadcrumbLink asChild className="text-foreground">
											<Link to={activeItem?.url || "/"}>
												{activeItem?.title}
											</Link>
										</BreadcrumbLink>
									</BreadcrumbItem>
								</BreadcrumbList>
							</Breadcrumb>
						)}
						{!isCloud && <TimeBadge />}
					</header>
					<main
						className={cn(
							"flex w-full min-w-0 flex-1 flex-col overflow-x-hidden px-4 pt-2 pb-10 sm:px-6",
						)}
					>
						<div
							key={pageKey(pathname)}
							className="t-route flex w-full min-w-0 flex-1 flex-col"
						>
							{children}
						</div>
					</main>
				</HeaderSlotProvider>
			</SidebarInset>
			{aside}
		</SidebarProvider>
	);
}
