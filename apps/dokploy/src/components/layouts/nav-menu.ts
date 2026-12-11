import type { inferRouterOutputs } from "@trpc/server";
import {
	Activity,
	BarChartHorizontalBigIcon,
	Bell,
	BlocksIcon,
	Bot,
	BotIcon,
	Box,
	Boxes,
	Building2,
	CalendarClock,
	ChartLine,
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
	HeartPulse,
	House,
	KeyRound,
	Layers,
	Lock,
	LockKeyhole,
	Logs,
	type LucideIcon,
	Network,
	Package,
	Palette,
	Rocket,
	ScrollText,
	Server,
	Settings,
	ShieldCheck,
	SlidersHorizontal,
	SquareTerminal,
	Tags,
	User,
	Users,
	Waypoints,
	Workflow,
} from "lucide-react";
import type { AppRouter } from "@/server/api/root";

type AuthQueryOutput = inferRouterOutputs<AppRouter>["user"]["get"];
type PermissionsOutput =
	inferRouterOutputs<AppRouter>["user"]["getPermissions"];

export type EnabledOpts = {
	auth?: AuthQueryOutput;
	permissions?: PermissionsOutput;
	isCloud: boolean;
};

export type NavLink = {
	title: string;
	url: string;
	icon: LucideIcon;
	/** Shown on hover, so a page's purpose is legible without opening it. */
	description?: string;
	/** Extra words the search palette matches on. */
	keywords?: string;
	isEnabled?: (opts: EnabledOpts) => boolean;
};

export type NavGroup = { title: string; icon: LucideIcon; items: NavLink[] };

const isAdmin = ({ auth }: EnabledOpts) =>
	auth?.role === "owner" || auth?.role === "admin";

/** Pages reached from the Servers tab row instead of the sidebar. */
const SERVER_SECTION: NavLink[] = [
	{
		title: "Servers",
		url: "/dashboard/servers",
		icon: Server,
		isEnabled: ({ permissions }) => !!permissions?.server.read,
	},
	{
		title: "Health",
		url: "/dashboard/system-health",
		icon: HeartPulse,
		description: "Disk, memory and container checks across your servers.",
		keywords: "system health",
		// Composes existing docker/server probes, so gate on the same reads
		isEnabled: ({ isCloud, permissions }) =>
			!isCloud && !!permissions?.docker.read,
	},
	{
		title: "Monitoring",
		url: "/dashboard/monitoring",
		icon: BarChartHorizontalBigIcon,
		keywords: "metrics cpu memory",
		// Not offered in cloud (product decision)
		isEnabled: ({ isCloud, permissions }) =>
			!isCloud && !!permissions?.monitoring.read && !!permissions?.docker.read,
	},
	{
		title: "Analytics",
		url: "/dashboard/analytics",
		icon: ChartLine,
		isEnabled: ({ permissions }) => !!permissions?.service.read,
	},
	{
		title: "Requests",
		url: "/dashboard/requests",
		icon: Forward,
		keywords: "traefik access log",
		isEnabled: ({ permissions, isCloud }) =>
			!!(permissions?.docker.read && !isCloud),
	},
	{
		title: "Docker",
		url: "/dashboard/docker",
		icon: BlocksIcon,
		keywords: "containers swarm networks",
		isEnabled: ({ permissions }) => !!permissions?.docker.read,
	},
	{
		title: "Traefik files",
		url: "/dashboard/traefik",
		icon: GalleryVerticalEnd,
		keywords: "traefik file system",
		isEnabled: ({ permissions }) => !!permissions?.traefikFiles.read,
	},
	{
		title: "Terminal",
		url: "/dashboard/terminals",
		icon: SquareTerminal,
		keywords: "shell ssh",
		// Same permission the terminal WebSocket enforces.
		isEnabled: ({ permissions }) => !!permissions?.server.terminal,
	},
	{
		title: "Sandboxes",
		url: "/dashboard/sandboxes",
		icon: Box,
		isEnabled: ({ permissions }) => !!permissions?.sandbox.read,
	},
];

/** The sidebar's "Servers" entry stands for the whole server section. */
const SERVERS_ENTRY_URL = "/dashboard/servers";

const SIDEBAR: NavLink[] = [
	{ title: "Home", url: "/dashboard/home", icon: House },
	{ title: "Projects", url: "/dashboard/projects", icon: Folder },
	{
		title: "Repositories",
		url: "/dashboard/repositories",
		icon: GitBranch,
		isEnabled: ({ permissions }) => !!permissions?.gitProviders.read,
	},
	{
		title: "Deployments",
		url: "/dashboard/deployments",
		icon: Rocket,
		isEnabled: ({ permissions }) => !!permissions?.deployment.read,
	},
	{
		title: "Logs",
		url: "/dashboard/logs",
		icon: FileSearch,
		isEnabled: ({ permissions }) => !!permissions?.service.read,
	},
	{
		title: "Backups",
		url: "/dashboard/backups",
		icon: DatabaseBackup,
		isEnabled: ({ isCloud, auth }) => !isCloud && auth?.role !== "member",
	},
	{
		title: "Schedules",
		url: "/dashboard/schedules",
		icon: CalendarClock,
		keywords: "cron jobs",
		// Matches the schedule.read gate the page and router enforce.
		isEnabled: ({ permissions }) => !!permissions?.schedule.read,
	},
	{ title: "Servers", url: SERVERS_ENTRY_URL, icon: Server },
	{
		title: "Vault",
		url: "/dashboard/vault",
		icon: Lock,
		keywords: "secrets",
		isEnabled: ({ isCloud }) => !isCloud,
	},
	{
		title: "Settings",
		url: "/dashboard/settings/profile",
		icon: Settings,
	},
];

/** Routes kept for old links and search, but not listed anywhere else. */
const OTHER_PAGES: NavLink[] = [
	{
		title: "All services",
		url: "/dashboard/overview",
		icon: Boxes,
		keywords: "inventory overview",
		isEnabled: ({ permissions }) => !!permissions?.service.read,
	},
	{
		title: "About & license",
		url: "/dashboard/settings/license",
		icon: FileLock,
		isEnabled: ({ auth }) => auth?.role === "owner",
	},
];

const SETTINGS: NavGroup[] = [
	{
		title: "Account",
		icon: User,
		items: [
			{ title: "Profile", url: "/dashboard/settings/profile", icon: User },
			{
				title: "Security",
				url: "/dashboard/settings/devices",
				description: "Active sessions, two-factor and passkeys.",
				icon: ShieldCheck,
				keywords: "password 2fa passkey sessions",
			},
		],
	},
	{
		title: "Organization",
		icon: Building2,
		items: [
			{
				title: "Members & access",
				url: "/dashboard/settings/users",
				description: "Invite people and choose what each role may do.",
				icon: Users,
				keywords: "users roles invite",
				isEnabled: ({ permissions }) => !!permissions?.member.read,
			},
			{
				title: "Authentication",
				url: "/dashboard/settings/authentication",
				description: "Which sign-in methods are allowed, and single sign-on.",
				icon: LockKeyhole,
				keywords: "sso oidc saml",
				isEnabled: (opts) => isAdmin(opts) && !opts.isCloud,
			},
			{
				title: "Agents",
				url: "/dashboard/settings/agents",
				description:
					"The assistant's rules, and service accounts with scoped API keys.",
				icon: Bot,
				keywords: "api keys service accounts assistant",
				isEnabled: ({ isCloud, auth }) => !isCloud && auth?.role !== "member",
			},
			{
				title: "Audit log",
				url: "/dashboard/settings/audit-logs",
				description: "Who changed what, and when.",
				icon: ClipboardList,
				isEnabled: ({ permissions }) => !!permissions?.auditLog.read,
			},
			{
				title: "Tags",
				url: "/dashboard/settings/tags",
				description: "Labels for grouping projects and services.",
				icon: Tags,
				isEnabled: ({ permissions }) => !!permissions?.tag.read,
			},
			{
				title: "Whitelabeling",
				url: "/dashboard/settings/whitelabeling",
				description: "Your own name, logo and colours on this dashboard.",
				icon: Palette,
				keywords: "branding logo",
				isEnabled: ({ auth, isCloud }) =>
					!!(auth?.role === "owner" && !isCloud),
			},
			{
				title: "Billing",
				url: "/dashboard/settings/billing",
				description: "Plan and payment method.",
				icon: CreditCard,
				isEnabled: ({ auth, isCloud }) => !!(auth?.role === "owner" && isCloud),
			},
		],
	},
	{
		title: "Platform",
		icon: Server,
		items: [
			{
				title: "Dokploy server",
				url: "/dashboard/settings/server",
				description:
					"Health, disk and resource use of the machine running Dokploy.",
				icon: Activity,
				keywords: "traefik cleanup update",
				isEnabled: ({ permissions, isCloud }) =>
					!!(permissions?.organization.update && !isCloud),
			},
			{
				title: "Defaults",
				url: "/dashboard/settings/defaults",
				description:
					"Images, refresh rates and timeouts Dokploy uses when you don't pick one.",
				icon: SlidersHorizontal,
				isEnabled: (opts) => !opts.isCloud && isAdmin(opts),
			},
			{
				title: "Builds",
				url: "/dashboard/settings/deployments",
				description: "Build concurrency and the queue of running builds.",
				icon: Boxes,
				keywords: "queue concurrency",
				isEnabled: ({ permissions, isCloud }) =>
					!!(permissions?.server.read && !isCloud),
			},
			{
				title: "CI runners",
				url: "/dashboard/settings/ci-runners",
				description: "GitHub Actions jobs on your build servers.",
				icon: Workflow,
				keywords: "github actions",
				isEnabled: (opts) => !opts.isCloud && isAdmin(opts),
			},
			{
				title: "Ansible",
				url: "/dashboard/settings/ansible",
				description: "Playbooks that set up and patch your servers.",
				icon: ScrollText,
				keywords: "playbooks",
				isEnabled: ({ isCloud, auth }) => !isCloud && auth?.role !== "member",
			},
			{
				title: "Service catalogue",
				url: "/dashboard/settings/engines",
				description: "Run more database and service types as managed stacks.",
				icon: Boxes,
				keywords: "databases engines services",
				isEnabled: ({ isCloud, auth }) => !isCloud && auth?.role !== "member",
			},
		],
	},
	{
		title: "Networking",
		icon: Globe,
		items: [
			{
				title: "Tunnels",
				url: "/dashboard/settings/tunnels",
				description:
					"Reach a host with no public IP through Cloudflare's edge.",
				icon: Cloud,
				keywords: "cloudflare",
				isEnabled: isAdmin,
			},
			{
				title: "Firewall",
				url: "/dashboard/settings/firewall",
				description: "Rules applied to your servers, and drift from them.",
				icon: ShieldCheck,
				isEnabled: ({ isCloud, auth }) => !isCloud && auth?.role !== "member",
			},
			{
				title: "Secure network",
				url: "/dashboard/settings/secure-network",
				description: "One private mesh network across your servers.",
				icon: Network,
				keywords: "mesh vpn",
				isEnabled: ({ isCloud, auth }) => !isCloud && auth?.role !== "member",
			},
			{
				title: "Certificates",
				url: "/dashboard/settings/certificates",
				description: "TLS certificates Traefik serves for your domains.",
				icon: FileLock,
				keywords: "tls ssl",
				isEnabled: ({ permissions }) => !!permissions?.certificate.read,
			},
			{
				title: "DNS",
				url: "/dashboard/settings/dns",
				description: "Let Dokploy create a domain's DNS record instead of you.",
				icon: Globe,
				keywords: "dns providers records",
				isEnabled: ({ permissions }) => !!permissions?.dnsProvider.read,
			},
			{
				title: "Middlewares",
				url: "/dashboard/settings/middlewares",
				description:
					"Rate limits, allowlists and passwords in front of your domains, per project or everywhere.",
				icon: Layers,
				keywords: "rate limit basic auth",
				isEnabled: isAdmin,
			},
		],
	},
	{
		title: "Integrations",
		icon: Waypoints,
		items: [
			{
				title: "Git providers",
				url: "/dashboard/settings/git-providers",
				description: "GitHub, GitLab and others Dokploy deploys from.",
				icon: GitBranch,
				keywords: "github gitlab gitea bitbucket",
				isEnabled: ({ permissions }) => !!permissions?.gitProviders.read,
			},
			{
				title: "Registries",
				url: "/dashboard/settings/registry",
				description: "Container registries to pull from and push to.",
				icon: Package,
				keywords: "docker registry",
				isEnabled: ({ permissions }) => !!permissions?.registry.read,
			},
			{
				title: "SSH keys",
				url: "/dashboard/settings/ssh-keys",
				description: "Keys used to reach your servers.",
				icon: KeyRound,
				isEnabled: ({ permissions }) => !!permissions?.sshKeys.read,
			},
			{
				title: "Notifications",
				url: "/dashboard/settings/notifications",
				description:
					"Where Dokploy sends alerts, and the SMTP used for invitations.",
				icon: Bell,
				keywords: "alerts slack email smtp",
				isEnabled: ({ permissions }) => !!permissions?.notification.read,
			},
			{
				title: "Logs & metrics",
				url: "/dashboard/settings/logs-and-metrics",
				description:
					"Ship logs and metrics to an observability provider or a log drain.",
				icon: Logs,
				keywords: "log drains telemetry otel",
				isEnabled: ({ permissions }) => !!permissions?.telemetryProvider.read,
			},
			{
				title: "AI provider",
				url: "/dashboard/settings/ai",
				description: "The model provider and key used by the assistant.",
				icon: BotIcon,
				keywords: "openai anthropic model",
				isEnabled: ({ permissions }) =>
					!!(
						permissions?.ai.read ||
						permissions?.ai.create ||
						permissions?.ai.update ||
						permissions?.ai.delete
					),
			},
		],
	},
];

export type Menu = {
	home: NavLink[];
	servers: NavLink[];
	settings: NavGroup[];
	other: NavLink[];
};

/** Filters every menu by the signed-in person's role and permissions. */
export function createMenuForAuthUser(opts: EnabledOpts): Menu {
	const enabled = (items: readonly NavLink[]) =>
		items.filter((item) => !item.isEnabled || item.isEnabled(opts));
	const servers = enabled(SERVER_SECTION);
	const home = enabled(SIDEBAR).flatMap((item) => {
		if (item.url !== SERVERS_ENTRY_URL) return [item];
		const first = servers[0];
		return first ? [{ ...item, url: first.url }] : [];
	});
	return {
		home,
		servers,
		settings: SETTINGS.map((group) => ({
			...group,
			items: enabled(group.items),
		})).filter((group) => group.items.length > 0),
		other: enabled(OTHER_PAGES),
	};
}

export function isActiveRoute(itemUrl: string, pathname: string): boolean {
	const normalizedItemUrl = itemUrl.replace("/projects", "/project");
	const normalizedPathname = pathname?.replace("/projects", "/project");
	if (!normalizedPathname) return false;
	if (normalizedPathname === normalizedItemUrl) return true;
	return (
		normalizedPathname.startsWith(normalizedItemUrl) &&
		normalizedPathname.charAt(normalizedItemUrl.length) === "/"
	);
}
