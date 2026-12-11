import { useNavigate } from "@tanstack/react-router";
import { FileSearch, Folder, Globe, Rocket, Server } from "lucide-react";
import { useMemo, useState } from "react";
import {
	createMenuForAuthUser,
	type NavLink,
} from "~/components/layouts/nav-menu";
import { ServiceTypeIcon } from "~/components/shared/service-type-icon";
import {
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandShortcut,
} from "~/components/ui/command";
import { extractServices, type Services } from "~/lib/services";
import { api, type RouterOutputs } from "~/utils/api";
import { StatusTooltip } from "../shared/status-tooltip";

type Project = RouterOutputs["project"]["all"][number];

type FoundService = Services & {
	projectId: string;
	projectName: string;
	environmentId: string;
	environmentName: string;
	href: string;
};

const servicesOf = (projects: Project[] | undefined): FoundService[] =>
	(projects ?? []).flatMap((project) =>
		project.environments.flatMap((environment) =>
			// project.all carries the same service columns the permissions list does.
			extractServices(environment as never).map((service) => ({
				...service,
				projectId: project.projectId,
				projectName: project.name,
				environmentId: environment.environmentId,
				environmentName: environment.name,
				href: `/dashboard/project/${project.projectId}/environment/${environment.environmentId}/services/${service.type}/${service.id}`,
			})),
		),
	);

// cmdk's default fuzzy match lets "stor" hit any value containing s, t, o
// and r in order; match whole words by prefix or substring instead.
export function searchScore(value: string, search: string) {
	const words = search.toLowerCase().split(/\s+/).filter(Boolean);
	if (words.length === 0) return 1;
	const haystack = value.toLowerCase();
	const tokens = haystack.split(/[\s/._-]+/);
	let score = 0;
	for (const word of words) {
		if (tokens.some((token) => token.startsWith(word))) score += 2;
		else if (haystack.includes(word)) score += 1;
		else return 0;
	}
	return score / (words.length * 2);
}

const PageItem = ({
	item,
	group,
	onSelect,
}: {
	item: NavLink;
	group: string;
	onSelect: (url: string) => void;
}) => (
	<CommandItem
		value={`${item.title} ${item.keywords ?? ""} ${group}`}
		onSelect={() => onSelect(item.url)}
	>
		<item.icon className="text-muted-foreground" />
		<span className="truncate">{item.title}</span>
		{group !== "Pages" && <CommandShortcut>{group}</CommandShortcut>}
	</CommandItem>
);

const SearchCommandDialog = ({
	open,
	onOpenChange: setOpen,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) => {
	const navigate = useNavigate();
	const [search, setSearch] = useState("");
	const { data: session } = api.user.session.useQuery();
	const enabled = !!session && open;
	const { data: auth } = api.user.get.useQuery(undefined, { enabled });
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery(undefined, {
		enabled,
	});
	const { data: projects } = api.project.all.useQuery(undefined, { enabled });
	const { data: domains } = api.overview.domains.useQuery(undefined, {
		enabled: enabled && !!permissions?.domain.read,
	});
	const { data: servers } = api.server.all.useQuery(undefined, {
		enabled: enabled && !!permissions?.server.read,
	});

	const menu = createMenuForAuthUser({
		auth,
		permissions,
		isCloud: !!isCloud,
	});
	const services = useMemo(() => servicesOf(projects), [projects]);
	const query = search.trim();

	const go = (to: string) => {
		setOpen(false);
		setSearch("");
		navigate({ to });
	};

	return (
		<CommandDialog
			open={open}
			onOpenChange={setOpen}
			title="Search"
			description="Find a page, project, service, domain or server."
			filter={searchScore}
		>
			<CommandInput
				placeholder="Search pages, projects, services, domains"
				value={search}
				onValueChange={setSearch}
			/>
			<CommandList className="max-h-[min(60vh,28rem)]">
				<CommandEmpty>Nothing matches “{query}”.</CommandEmpty>
				<CommandGroup heading="Pages">
					{[...menu.home, ...menu.servers, ...menu.other]
						.filter(
							(item, index, all) =>
								all.findIndex((other) => other.url === item.url) === index,
						)
						.map((item) => (
							<PageItem
								key={item.url}
								item={item}
								group="Pages"
								onSelect={go}
							/>
						))}
				</CommandGroup>
				{query && (
					<CommandGroup heading="Settings">
						{menu.settings.flatMap((group) =>
							group.items.map((item) => (
								<PageItem
									key={item.url}
									item={item}
									group={group.title}
									onSelect={go}
								/>
							)),
						)}
					</CommandGroup>
				)}
				<CommandGroup heading="Projects">
					{projects?.map((project) => {
						const environment =
							project.environments.find((env) => env.isDefault) ??
							project.environments[0];
						if (!environment) return null;
						return (
							<CommandItem
								key={project.projectId}
								value={`project ${project.name} ${project.projectId}`}
								onSelect={() =>
									go(
										`/dashboard/project/${project.projectId}/environment/${environment.environmentId}`,
									)
								}
							>
								<Folder className="text-muted-foreground" />
								<span className="truncate">{project.name}</span>
								<CommandShortcut className="tracking-normal">
									{environment.name}
								</CommandShortcut>
							</CommandItem>
						);
					})}
				</CommandGroup>
				<CommandGroup heading="Services">
					{services.map((service) => (
						<CommandItem
							key={service.id}
							value={`service ${service.name} ${service.appName} ${service.projectName} ${service.environmentName} ${service.id}`}
							onSelect={() => go(service.href)}
						>
							<ServiceTypeIcon type={service.type} className="size-5" />
							<span className="min-w-0 flex-1 truncate">
								{service.name}
								<span className="ml-2 text-xs text-muted-foreground">
									{service.projectName} / {service.environmentName}
								</span>
							</span>
							<StatusTooltip status={service.status} />
						</CommandItem>
					))}
				</CommandGroup>
				{query && (
					<CommandGroup heading="Service actions">
						{services.flatMap((service) => {
							const actions = [
								...(service.type === "application" || service.type === "compose"
									? [
											{
												label: "Deployments",
												icon: Rocket,
												tab: "deployments",
											},
										]
									: []),
								{ label: "Logs", icon: FileSearch, tab: "logs" },
							];
							return actions.map((action) => (
								<CommandItem
									key={`${service.id}-${action.tab}`}
									value={`${action.label} ${service.name} ${service.appName} ${service.projectName}`}
									onSelect={() => go(`${service.href}?tab=${action.tab}`)}
								>
									<action.icon className="text-muted-foreground" />
									<span className="truncate">
										{action.label}
										<span className="text-muted-foreground">
											{" "}
											of {service.name}
										</span>
									</span>
								</CommandItem>
							));
						})}
					</CommandGroup>
				)}
				{query && (domains?.length ?? 0) > 0 && (
					<CommandGroup heading="Domains">
						{domains?.map((domain) => (
							<CommandItem
								key={domain.domainId}
								value={`domain ${domain.host}${domain.path ?? ""} ${domain.serviceName} ${domain.domainId}`}
								onSelect={() =>
									go(
										`/dashboard/project/${domain.projectId}/environment/${domain.environmentId}/services/${domain.serviceOwnerType}/${domain.serviceOwnerId}?tab=domains`,
									)
								}
							>
								<Globe className="text-muted-foreground" />
								<span className="truncate">
									{domain.host}
									{domain.path && domain.path !== "/" ? domain.path : ""}
								</span>
								<CommandShortcut className="tracking-normal">
									{domain.serviceName}
								</CommandShortcut>
							</CommandItem>
						))}
					</CommandGroup>
				)}
				{(servers?.length ?? 0) > 0 && (
					<CommandGroup heading="Servers">
						{servers?.map((server) => (
							<CommandItem
								key={server.serverId}
								value={`server ${server.name} ${server.ipAddress} ${server.serverId}`}
								onSelect={() => go("/dashboard/servers")}
							>
								<Server className="text-muted-foreground" />
								<span className="truncate">{server.name}</span>
								<CommandShortcut className="tracking-normal">
									{server.ipAddress}
								</CommandShortcut>
							</CommandItem>
						))}
					</CommandGroup>
				)}
			</CommandList>
		</CommandDialog>
	);
};

export default SearchCommandDialog;
