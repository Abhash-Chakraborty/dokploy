import { useNavigate } from "@tanstack/react-router";
import {
	BookIcon,
	CircuitBoard,
	Database,
	GlobeIcon,
	LifeBuoy,
	Network,
	PackagePlus,
	Wrench,
} from "lucide-react";
import React from "react";
import {
	MariadbIcon,
	MongodbIcon,
	MysqlIcon,
	PostgresqlIcon,
	RedisIcon,
} from "~/components/icons/data-tools-icons";
import {
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
} from "~/components/ui/command";
import { extractServices, type Services } from "~/lib/services";
import { api } from "~/utils/api";
import { StatusTooltip } from "../shared/status-tooltip";

// Extended Services type to include environmentId and environmentName for search navigation
type SearchServices = Services & {
	environmentId: string;
	environmentName: string;
};

const extractAllServicesFromProject = (project: any): SearchServices[] => {
	const allServices: SearchServices[] = [];

	// Iterate through all environments in the project
	project.environments?.forEach((environment: any) => {
		const environmentServices = extractServices(environment);
		const servicesWithEnvironmentId: SearchServices[] = environmentServices.map(
			(service) => ({
				...service,
				environmentId: environment.environmentId,
				environmentName: environment.name,
			}),
		);
		allServices.push(...servicesWithEnvironmentId);
	});

	return allServices;
};

const SearchCommandDialog = ({
	open,
	onOpenChange: setOpen,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) => {
	const navigate = useNavigate();
	const [search, setSearch] = React.useState("");
	const { data: session } = api.user.session.useQuery();
	const { data } = api.project.all.useQuery(undefined, {
		enabled: !!session,
	});
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: permissions } = api.user.getPermissions.useQuery(undefined, {
		enabled: !!session,
	});
	const { data: auth } = api.user.get.useQuery(undefined, {
		enabled: !!session,
	});
	// Upkeep, Network and Recovery are owner/admin-only on the server.
	const isAdmin = auth?.role === "owner" || auth?.role === "admin";

	return (
		<div>
			<CommandDialog open={open} onOpenChange={setOpen}>
				<CommandInput
					placeholder={"Search projects or settings"}
					value={search}
					onValueChange={setSearch}
				/>
				<CommandList>
					<CommandEmpty>
						No projects added yet. Click on Create project.
					</CommandEmpty>
					<CommandGroup heading={"Projects"}>
						<>
							{data?.map((project) => {
								// Find default environment from accessible environments, or fall back to first accessible environment
								const defaultEnvironment =
									project.environments.find(
										(environment) => environment.isDefault,
									) || project?.environments?.[0];

								if (!defaultEnvironment) return null;

								return (
									<CommandItem
										key={project.projectId}
										onSelect={() => {
											navigate({
												to: "/dashboard/project/$projectId/environment/$environmentId",
												params: {
													projectId: project.projectId,
													environmentId: defaultEnvironment.environmentId,
												},
											});
											setOpen(false);
										}}
									>
										<BookIcon className="size-4 text-muted-foreground mr-2" />
										{project.name} / {defaultEnvironment.name}
									</CommandItem>
								);
							})}
						</>
					</CommandGroup>
					<CommandSeparator />
					<CommandGroup heading={"Services"}>
						<>
							{data?.map((project) => {
								const applications: SearchServices[] =
									extractAllServicesFromProject(project);
								return applications.map((application) => (
									<CommandItem
										key={application.id}
										onSelect={() => {
											navigate({
												to: `/dashboard/project/${project.projectId}/environment/${application.environmentId}/services/${application.type}/${application.id}`,
											});
											setOpen(false);
										}}
									>
										{application.type === "postgres" && (
											<PostgresqlIcon className="h-6 w-6 mr-2" />
										)}
										{application.type === "redis" && (
											<RedisIcon className="h-6 w-6 mr-2" />
										)}
										{application.type === "mariadb" && (
											<MariadbIcon className="h-6 w-6 mr-2" />
										)}
										{application.type === "mongo" && (
											<MongodbIcon className="h-6 w-6 mr-2" />
										)}
										{application.type === "mysql" && (
											<MysqlIcon className="h-6 w-6 mr-2" />
										)}
										{application.type === "application" && (
											<GlobeIcon className="h-6 w-6 mr-2" />
										)}
										{application.type === "compose" && (
											<CircuitBoard className="h-6 w-6 mr-2" />
										)}
										<span className="grow">
											{project.name} / {application.environmentName} /{" "}
											{application.name}{" "}
											<div style={{ display: "none" }}>{application.id}</div>
										</span>
										<div>
											<StatusTooltip status={application.status} />
										</div>
									</CommandItem>
								));
							})}
						</>
					</CommandGroup>
					<CommandSeparator />
					{permissions?.service.create && (
						<>
							<CommandGroup heading={"Servers"}>
								<CommandItem
									keywords={["import", "docker", "compose", "unmanaged"]}
									onSelect={() => {
										navigate({ to: "/dashboard/adopt" });
										setOpen(false);
									}}
								>
									<PackagePlus className="size-4 text-muted-foreground mr-2" />
									Adopt containers
								</CommandItem>
								<CommandItem
									keywords={[
										"database",
										"servers",
										"placement",
										"replica",
										"move",
									]}
									onSelect={() => {
										navigate({ to: "/dashboard/database-pool" });
										setOpen(false);
									}}
								>
									<Database className="size-4 text-muted-foreground mr-2" />
									Database pool
								</CommandItem>
								{isAdmin && (
									<CommandItem
										keywords={[
											"maintenance",
											"disk",
											"forecast",
											"certificates",
											"right-sizing",
											"memory",
										]}
										onSelect={() => {
											navigate({ to: "/dashboard/upkeep" });
											setOpen(false);
										}}
									>
										<Wrench className="size-4 text-muted-foreground mr-2" />
										Upkeep
									</CommandItem>
								)}
								{isAdmin && (
									<CommandItem
										keywords={[
											"mesh",
											"netbird",
											"tailscale",
											"headscale",
											"acl",
											"policy",
											"devices",
											"vpn",
										]}
										onSelect={() => {
											navigate({ to: "/dashboard/network" });
											setOpen(false);
										}}
									>
										<Network className="size-4 text-muted-foreground mr-2" />
										Network
									</CommandItem>
								)}
								{isAdmin && (
									<CommandItem
										keywords={[
											"restore",
											"disaster",
											"drill",
											"backup",
											"lost",
										]}
										onSelect={() => {
											navigate({ to: "/dashboard/recovery" });
											setOpen(false);
										}}
									>
										<LifeBuoy className="size-4 text-muted-foreground mr-2" />
										Recovery
									</CommandItem>
								)}
							</CommandGroup>
							<CommandSeparator />
						</>
					)}
					<CommandGroup heading={"Application"} hidden={true}>
						<CommandItem
							onSelect={() => {
								navigate({ to: "/dashboard/home" });
								setOpen(false);
							}}
						>
							Projects
						</CommandItem>
						<CommandItem
							onSelect={() => {
								navigate({ to: "/dashboard/deployments" });
								setOpen(false);
							}}
						>
							Deployments
						</CommandItem>
						{!isCloud && (
							<>
								{permissions?.monitoring.read && permissions?.docker.read && (
									<CommandItem
										onSelect={() => {
											navigate({ to: "/dashboard/monitoring" });
											setOpen(false);
										}}
									>
										Monitoring
									</CommandItem>
								)}
								<CommandItem
									onSelect={() => {
										navigate({ to: "/dashboard/traefik" });
										setOpen(false);
									}}
								>
									Traefik
								</CommandItem>
								<CommandItem
									onSelect={() => {
										navigate({ to: "/dashboard/docker" });
										setOpen(false);
									}}
								>
									Docker
								</CommandItem>
								<CommandItem
									onSelect={() => {
										navigate({ to: "/dashboard/requests" });
										setOpen(false);
									}}
								>
									Requests
								</CommandItem>
								<CommandItem
									onSelect={() => {
										navigate({ to: "/dashboard/settings/security" });
										setOpen(false);
									}}
								>
									Security
								</CommandItem>
							</>
						)}
						<CommandItem
							onSelect={() => {
								navigate({ to: "/dashboard/settings/profile" });
								setOpen(false);
							}}
						>
							Settings
						</CommandItem>
					</CommandGroup>
				</CommandList>
			</CommandDialog>
		</div>
	);
};

export default SearchCommandDialog;
