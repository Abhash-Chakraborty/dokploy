"use client";

import { Link, useRouterState } from "@tanstack/react-router";
import {
	ArrowLeft,
	Bell,
	Bot,
	ChevronsUpDown,
	Search,
	Star,
	Trash2,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { TruncateTooltip } from "~/components/shared/truncate-tooltip";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbSeparator,
} from "~/components/ui/breadcrumb";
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
	SidebarProvider,
	SidebarRail,
	SidebarTrigger,
	useSidebar,
} from "~/components/ui/sidebar";
import { authClient } from "~/lib/auth-client";
import { useScrollStrip } from "~/lib/use-scroll-strip";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";
import { DialogAction } from "../shared/dialog-action";
import { Logo } from "../shared/logo";
import { Button } from "../ui/button";
import { HeaderSlotProvider, useHeaderSlotHost } from "./header-slot";
import {
	createMenuForAuthUser,
	isActiveRoute,
	type NavGroup,
	type NavLink,
} from "./nav-menu";
import { isMac, openAssistant, openSearch } from "./shell-events";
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

interface Props {
	children: React.ReactNode;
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
										pendingCount > 0
											? `Invitations (${pendingCount} pending)`
											: "Invitations"
									}
									className={cn(
										"relative",
										isCollapsed && "h-8 w-8 p-1.5 mx-auto",
									)}
								>
									<Bell className="size-4" />
									{pendingCount > 0 && (
										<span className="absolute top-0 right-0 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-medium text-primary-foreground tabular-nums">
											{pendingCount}
										</span>
									)}
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent
								align="start"
								side={"right"}
								className="w-80"
							>
								<DropdownMenuLabel>Pending invitations</DropdownMenuLabel>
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
									{invitations && invitations.length > 0 ? (
										invitations.map((invitation) => (
											<div key={invitation.id} className="flex flex-col gap-2">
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
															toast.success("Invitation accepted successfully");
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
									) : pendingCount === 0 ? (
										<DropdownMenuItem disabled>
											No pending invitations
										</DropdownMenuItem>
									) : null}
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

function NavEntry({ item, isActive }: { item: NavLink; isActive: boolean }) {
	return (
		<SidebarMenuItem>
			<SidebarMenuButton asChild tooltip={item.title} isActive={isActive}>
				<Link to={item.url} title={item.description}>
					<item.icon />
					<span>{item.title}</span>
				</Link>
			</SidebarMenuButton>
		</SidebarMenuItem>
	);
}

function SearchButton() {
	const [shortcut, setShortcut] = useState("Ctrl K");
	useEffect(() => setShortcut(isMac() ? "⌘K" : "Ctrl K"), []);
	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				tooltip={`Search (${shortcut})`}
				onClick={openSearch}
				className="text-muted-foreground"
			>
				<Search />
				<span>Search</span>
				<kbd className="ml-auto rounded border bg-background px-1.5 font-sans text-[10px] leading-4 text-muted-foreground group-data-[collapsible=icon]:hidden">
					{shortcut}
				</kbd>
			</SidebarMenuButton>
		</SidebarMenuItem>
	);
}

/** Server and health pages share one tab row instead of a sidebar group each. */
function ServersTabRow({
	items,
	pathname,
}: {
	items: NavLink[];
	pathname: string;
}) {
	const navRef = useRef<HTMLElement>(null);
	useScrollStrip(navRef, '[aria-current="page"]');
	return (
		<nav
			ref={navRef}
			aria-label="Servers"
			className="no-scrollbar scroll-fade-x -mx-1 flex shrink-0 gap-1 overflow-x-auto border-b px-1 pb-px"
		>
			{items.map((item) => {
				const isActive = isActiveRoute(item.url, pathname);
				return (
					<Link
						key={item.url}
						to={item.url}
						title={item.description}
						aria-current={isActive ? "page" : undefined}
						className={cn(
							"relative -mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-2 py-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground",
							isActive && "border-foreground text-foreground",
						)}
					>
						<item.icon className="size-4" />
						{item.title}
					</Link>
				);
			})}
		</nav>
	);
}

// Remembered so "Back" returns to the page settings were opened from.
let lastPageOutsideSettings = "/dashboard/home";

/** The sidebar's settings mode: replaces the main menu instead of nesting a second one. */
function SettingsSidebarNav({
	groups,
	pathname,
}: {
	groups: NavGroup[];
	pathname: string;
}) {
	const [query, setQuery] = useState("");
	const q = query.trim().toLowerCase();
	const filtered = q
		? groups
				.map((group) => ({
					...group,
					items: group.items.filter((item) =>
						`${group.title} ${item.title} ${item.description ?? ""} ${item.keywords ?? ""}`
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
							<NavEntry
								key={item.url}
								item={item}
								isActive={isActiveRoute(item.url, pathname)}
							/>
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

export default function Page({ children }: Props) {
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

	const menu = createMenuForAuthUser({
		auth,
		permissions,
		isCloud: !!isCloud,
	});
	const headerSlot = useHeaderSlotHost();

	const settingsItems = menu.settings.flatMap((group) => group.items);
	const activeSetting = settingsItems.find((item) =>
		isActiveRoute(item.url, pathname),
	);
	const isSettings = !!activeSetting;
	const activeServerPage = menu.servers.find((item) =>
		isActiveRoute(item.url, pathname),
	);
	const serversEntry = menu.home.find((item) => item.title === "Servers");
	// Settings first: the home menu's "Settings" entry also points at a
	// settings page and would otherwise win.
	const activeItem =
		activeSetting ??
		(activeServerPage && serversEntry) ??
		menu.home.find((item) => isActiveRoute(item.url, pathname)) ??
		menu.other.find((item) => isActiveRoute(item.url, pathname));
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
						<SettingsSidebarNav groups={menu.settings} pathname={pathname} />
					) : (
						<SidebarGroup>
							<SidebarMenu>
								<SearchButton />
								{menu.home.map((item) => (
									<NavEntry
										key={item.title}
										item={item}
										isActive={item === activeItem}
									/>
								))}
							</SidebarMenu>
						</SidebarGroup>
					)}
					{/* In the scrolling list, so a long settings menu is never covered. */}
					{!isCloud && (
						<SidebarGroup className="mt-auto">
							<SidebarMenu className="gap-0.5">
								<Suspense>
									{permissions?.organization.update && (
										<SidebarMenuItem>
											<UpdateServerButton />
										</SidebarMenuItem>
									)}
									<SidebarMenuItem>
										<ActivityButton />
									</SidebarMenuItem>
								</Suspense>
							</SidebarMenu>
						</SidebarGroup>
					)}
				</SidebarContent>
				<SidebarFooter className="gap-1">
					<SidebarMenu className="gap-0.5">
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
											<BreadcrumbItem className="max-sm:hidden">
												<BreadcrumbLink asChild>
													<Link to="/dashboard/settings/profile">Settings</Link>
												</BreadcrumbLink>
											</BreadcrumbItem>
											<BreadcrumbSeparator className="max-sm:hidden" />
										</>
									)}
									<BreadcrumbItem className="min-w-0">
										<BreadcrumbLink
											asChild
											className="truncate text-foreground"
										>
											<Link
												to={activeServerPage?.url || activeItem?.url || "/"}
											>
												{activeServerPage?.title ?? activeItem?.title}
											</Link>
										</BreadcrumbLink>
									</BreadcrumbItem>
								</BreadcrumbList>
							</Breadcrumb>
						)}
						<div className="-mr-1.5 flex shrink-0 items-center gap-0.5">
							<Button
								variant="ghost"
								size="icon-sm"
								className="text-muted-foreground md:hidden"
								aria-label="Search"
								onClick={openSearch}
							>
								<Search className="size-4" />
							</Button>
							<Button
								variant="ghost"
								size="icon-sm"
								className="text-muted-foreground"
								aria-label="Open the assistant"
								title="Assistant"
								onClick={openAssistant}
							>
								<Bot className="size-4" />
							</Button>
						</div>
					</header>
					<main
						className={cn(
							"flex w-full min-w-0 flex-1 flex-col overflow-x-hidden px-4 pt-2 pb-10 sm:px-6",
						)}
					>
						{activeServerPage && menu.servers.length > 1 && (
							<ServersTabRow items={menu.servers} pathname={pathname} />
						)}
						<div
							key={pageKey(pathname)}
							className="t-route flex w-full min-w-0 flex-1 flex-col"
						>
							{children}
						</div>
					</main>
				</HeaderSlotProvider>
			</SidebarInset>
		</SidebarProvider>
	);
}
