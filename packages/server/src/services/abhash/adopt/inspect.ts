export type DockerInspect = {
	Id: string;
	Name?: string;
	Image?: string;
	Created?: string;
	Config?: {
		Image?: string;
		Env?: string[] | null;
		Cmd?: string[] | null;
		Entrypoint?: string[] | null;
		Labels?: Record<string, string> | null;
		WorkingDir?: string;
		User?: string;
	};
	State?: { Status?: string; Running?: boolean };
	HostConfig?: {
		RestartPolicy?: { Name?: string; MaximumRetryCount?: number };
		PortBindings?: Record<
			string,
			{ HostIp?: string; HostPort?: string }[] | null
		> | null;
	};
	Mounts?: {
		Type?: string;
		Name?: string;
		Source?: string;
		Destination?: string;
		RW?: boolean;
	}[];
	NetworkSettings?: { Networks?: Record<string, unknown> | null };
};

export type PortBinding = {
	hostIp: string;
	hostPort: number;
	containerPort: number;
	protocol: "tcp" | "udp";
};

export type ContainerMount = {
	type: "volume" | "bind" | "tmpfs" | "other";
	name: string | null;
	source: string;
	destination: string;
	readOnly: boolean;
	/** A volume Docker named with a hash, not one the user named. */
	anonymous: boolean;
};

export type ContainerInfo = {
	id: string;
	name: string;
	image: string;
	imageId: string;
	state: string;
	running: boolean;
	created: string | null;
	labels: Record<string, string>;
	env: string[];
	cmd: string[] | null;
	entrypoint: string[] | null;
	ports: PortBinding[];
	mounts: ContainerMount[];
	restartPolicy: { name: string; maxRetries: number };
	networks: string[];
	composeProject: string | null;
	composeService: string | null;
	composeConfigFiles: string[];
	composeWorkingDir: string | null;
};

const COMPOSE_PROJECT = "com.docker.compose.project";

const ANONYMOUS_VOLUME = /^[0-9a-f]{64}$/;

export const parsePorts = (
	bindings: NonNullable<DockerInspect["HostConfig"]>["PortBindings"],
): PortBinding[] => {
	const ports: PortBinding[] = [];
	const seen = new Set<string>();
	for (const [key, hosts] of Object.entries(bindings ?? {})) {
		const [port, proto = "tcp"] = key.split("/");
		const containerPort = Number(port);
		if (!Number.isInteger(containerPort)) continue;
		if (proto !== "tcp" && proto !== "udp") continue;
		for (const host of hosts ?? []) {
			const hostPort = Number(host.HostPort);
			if (!Number.isInteger(hostPort) || hostPort <= 0) continue;
			const hostIp = host.HostIp ?? "";
			// Docker lists 0.0.0.0 and :: separately for one -p flag.
			const id = `${hostIp === "::" ? "" : hostIp}|${hostPort}|${containerPort}|${proto}`;
			if (seen.has(id)) continue;
			seen.add(id);
			ports.push({ hostIp, hostPort, containerPort, protocol: proto });
		}
	}
	return ports.sort((a, b) => a.hostPort - b.hostPort);
};

const parseMounts = (mounts: DockerInspect["Mounts"]): ContainerMount[] =>
	(mounts ?? []).map((mount) => {
		const type =
			mount.Type === "volume" || mount.Type === "bind" || mount.Type === "tmpfs"
				? mount.Type
				: "other";
		const name = type === "volume" ? (mount.Name ?? null) : null;
		return {
			type,
			name,
			source: mount.Source ?? "",
			destination: mount.Destination ?? "",
			readOnly: mount.RW === false,
			anonymous: !!name && ANONYMOUS_VOLUME.test(name),
		};
	});

export const parseInspect = (raw: DockerInspect): ContainerInfo => {
	const labels = raw.Config?.Labels ?? {};
	const list = (value?: string) =>
		(value ?? "")
			.split(",")
			.map((entry) => entry.trim())
			.filter(Boolean);
	return {
		id: raw.Id,
		name: (raw.Name ?? "").replace(/^\//, ""),
		image: raw.Config?.Image ?? raw.Image ?? "",
		imageId: raw.Image ?? "",
		state: raw.State?.Status ?? "unknown",
		running: raw.State?.Running === true,
		created: raw.Created ?? null,
		labels,
		env: raw.Config?.Env ?? [],
		cmd: raw.Config?.Cmd ?? null,
		entrypoint: raw.Config?.Entrypoint ?? null,
		ports: parsePorts(raw.HostConfig?.PortBindings),
		mounts: parseMounts(raw.Mounts),
		restartPolicy: {
			name: raw.HostConfig?.RestartPolicy?.Name || "no",
			maxRetries: raw.HostConfig?.RestartPolicy?.MaximumRetryCount ?? 0,
		},
		networks: Object.keys(raw.NetworkSettings?.Networks ?? {}).sort(),
		composeProject: labels[COMPOSE_PROJECT] || null,
		composeService: labels["com.docker.compose.service"] || null,
		composeConfigFiles: list(labels["com.docker.compose.project.config_files"]),
		composeWorkingDir: labels["com.docker.compose.project.working_dir"] || null,
	};
};

export const DOKPLOY_INFRA = new Set([
	"dokploy",
	"dokploy-postgres",
	"dokploy-redis",
	"dokploy-traefik",
	"dokploy-monitoring",
]);

export type ManagedReason = "swarm" | "sandbox" | "dokploy" | "service";

/** Why Dokploy already owns this container, or null when it does not. */
export const managedReason = (
	container: Pick<ContainerInfo, "name" | "labels" | "composeProject">,
	appNames: ReadonlySet<string>,
): ManagedReason | null => {
	const { labels, name, composeProject } = container;
	if (labels["com.docker.swarm.service.name"]) return "swarm";
	if (labels["com.docker.stack.namespace"]) return "swarm";
	if ("com.abhash.sandbox" in labels) return "sandbox";
	if (
		Object.keys(labels).some(
			(key) => key.startsWith("dokploy.") || key.startsWith("com.dokploy"),
		)
	)
		return "dokploy";
	if (DOKPLOY_INFRA.has(name) || /^dokploy[-_.]/.test(name)) return "dokploy";
	if (composeProject && appNames.has(composeProject)) return "service";
	if (appNames.has(name)) return "service";
	return null;
};

export type UnmanagedContainer = {
	id: string;
	name: string;
	image: string;
	state: string;
	running: boolean;
	created: string | null;
	ports: PortBinding[];
	envCount: number;
	mounts: ContainerMount[];
	restartPolicy: string;
	networks: string[];
	service: string | null;
};

export type UnmanagedProject = {
	project: string;
	configFiles: string[];
	workingDir: string | null;
	running: number;
	containers: UnmanagedContainer[];
};

export type UnmanagedList = {
	projects: UnmanagedProject[];
	containers: UnmanagedContainer[];
	stats: {
		projects: number;
		containers: number;
		running: number;
		total: number;
		managed: number;
	};
};

// Env values stay on the server: the list only says how many there are.
export const summarize = (container: ContainerInfo): UnmanagedContainer => ({
	id: container.id,
	name: container.name,
	image: container.image,
	state: container.state,
	running: container.running,
	created: container.created,
	ports: container.ports,
	envCount: container.env.length,
	mounts: container.mounts,
	restartPolicy: container.restartPolicy.name,
	networks: container.networks,
	service: container.composeService,
});

export const groupUnmanaged = (
	all: ContainerInfo[],
	appNames: ReadonlySet<string>,
): UnmanagedList => {
	const unmanaged = all.filter(
		(container) => managedReason(container, appNames) === null,
	);
	const byProject = new Map<string, ContainerInfo[]>();
	const standalone: ContainerInfo[] = [];
	for (const container of unmanaged) {
		if (container.composeProject) {
			const list = byProject.get(container.composeProject) ?? [];
			list.push(container);
			byProject.set(container.composeProject, list);
		} else {
			standalone.push(container);
		}
	}
	const projects = [...byProject.entries()]
		.map(([project, containers]) => {
			const withFiles =
				containers.find((c) => c.composeConfigFiles.length > 0) ??
				containers[0];
			return {
				project,
				configFiles: withFiles?.composeConfigFiles ?? [],
				workingDir: withFiles?.composeWorkingDir ?? null,
				running: containers.filter((c) => c.running).length,
				containers: containers
					.map(summarize)
					.sort((a, b) => a.name.localeCompare(b.name)),
			};
		})
		.sort((a, b) => a.project.localeCompare(b.project));
	return {
		projects,
		containers: standalone
			.map(summarize)
			.sort((a, b) => a.name.localeCompare(b.name)),
		stats: {
			projects: projects.length,
			containers: standalone.length,
			running: unmanaged.filter((c) => c.running).length,
			total: unmanaged.length,
			managed: all.length - unmanaged.length,
		},
	};
};
