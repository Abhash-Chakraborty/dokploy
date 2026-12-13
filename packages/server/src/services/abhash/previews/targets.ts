import { docker } from "../../../constants";
import type { PreviewSourceKind } from "../../../db/schema/abhash-previews";

export type PreviewSource = PreviewSourceKind;

/** One address the preview browser may try; `label` is what the preview row shows. */
export type PreviewTarget = {
	url: string;
	label: string;
	source: PreviewSource;
	network?: string;
	port?: number;
};

export type TargetDomain = {
	host: string;
	https: boolean;
	path: string | null;
	port?: number | null;
	serviceName?: string | null;
	enabled?: boolean;
	forwardAuthEnabled?: boolean;
};

export type TargetService = {
	/** Swarm service of an application or preview, compose project, or stack namespace. */
	kind: "application" | "compose" | "stack";
	appName: string;
	domains: TargetDomain[];
	/** Container ports the service is known to serve HTTP on (domain ports, application ports). */
	hints?: { port: number; serviceName?: string | null }[];
};

/** The fields of dockerode's ContainerInfo that discovery reads. */
export type ContainerSummary = {
	Id: string;
	Names?: string[];
	Created?: number;
	Labels?: Record<string, string>;
	State?: string;
	Ports?: {
		IP?: string;
		PrivatePort: number;
		PublicPort?: number;
		Type: string;
	}[];
	NetworkSettings?: {
		Networks?: Record<string, { IPAddress?: string; NetworkID?: string }>;
	};
};

export type ContainerLister = {
	listContainers: (options: { filters: string }) => Promise<ContainerSummary[]>;
};

const MAX_TARGETS = 8;
const PORTS_PER_CONTAINER = 3;

/** Earlier is likelier to be the page someone opens. */
const WEB_PORTS = [
	80, 3000, 8080, 8000, 5173, 4321, 3001, 8081, 5000, 4000, 8888, 9000, 9001,
	8090, 4200, 1337, 2368, 8008, 7860, 8501, 5678, 443, 8443, 9443,
];
const HTTPS_PORTS = new Set([443, 8443, 9443]);

const NOT_HTTP = new Set([
	21, 22, 23, 25, 53, 110, 143, 389, 465, 587, 636, 993, 995, 1433, 1521, 1883,
	2375, 2376, 2377, 3306, 3478, 4222, 4369, 5432, 5433, 5671, 5672, 6379, 6380,
	6443, 7946, 8883, 9042, 9092, 9093, 11211, 25565, 26257, 27017, 27018, 27019,
	50051,
]);

const WEB_NAMES = ["web", "app", "frontend", "server", "nginx", "caddy"];
const GUESSED_PORTS = [80, 3000, 8080];
const UNUSABLE_NETWORKS = new Set(["host", "none", "ingress"]);

const withPath = (path: string | null | undefined) => {
	const chosen = path || "/";
	return chosen.startsWith("/") ? chosen : `/${chosen}`;
};

export const buildPreviewUrl = (domain: TargetDomain, settingsPath: string) => {
	const base = `${domain.https ? "https" : "http"}://${domain.host}`;
	return `${base}${withPath(settingsPath && settingsPath !== "/" ? settingsPath : domain.path)}`;
};

export const domainTargets = (
	domains: TargetDomain[],
	settingsPath: string,
) => {
	const seen = new Set<string>();
	return domains
		.filter((domain) => domain.enabled !== false)
		.sort((a, b) => Number(b.https) - Number(a.https))
		.map((domain): PreviewTarget & { gated: boolean } => {
			const url = buildPreviewUrl(domain, settingsPath);
			return {
				url,
				label: url,
				source: "domain",
				gated: Boolean(domain.forwardAuthEnabled),
			};
		})
		.filter((target) => !seen.has(target.url) && seen.add(target.url));
};

const ROUTER_RULE = /^traefik\.http\.routers\.([^.]+)\.rule$/;

/** The hosts in a Traefik rule: Host(`a.example`) or Host(`a.example`, `b.example`), with a PathPrefix if there is one. */
export const hostsInRule = (rule: string) => {
	const hosts = [...rule.matchAll(/\bHost\(([^)]*)\)/g)].flatMap((match) =>
		[...(match[1] ?? "").matchAll(/[`"']([^`"']+)[`"']/g)].map(
			(host) => host[1] as string,
		),
	);
	const prefix = rule.match(/\bPathPrefix\(\s*[`"']([^`"']+)[`"']\s*\)/)?.[1];
	return {
		hosts: hosts.filter((host) => /^[a-z0-9.-]+$/i.test(host)),
		path: prefix ?? null,
	};
};

/**
 * Domains a service publishes through its own Traefik labels instead of
 * Dokploy's domain settings (common in compose files copied from a
 * project's docs). Without them such a service was only previewed over its
 * container address, where single-page apps that need a secure origin for
 * sign-in render blank.
 */
const score = (path: string | null, https: boolean) =>
	(!path || path === "/" ? 2 : 0) + (https ? 1 : 0);

export const labelDomains = (
	containers: ContainerSummary[],
): TargetDomain[] => {
	const found = new Map<string, TargetDomain>();
	for (const container of containers) {
		if (container.State && container.State !== "running") continue;
		const labels = container.Labels ?? {};
		if (labels["traefik.enable"] === "false") continue;
		for (const [key, rule] of Object.entries(labels)) {
			const router = key.match(ROUTER_RULE)?.[1];
			if (!router) continue;
			const prefix = `traefik.http.routers.${router}.`;
			const entrypoints = (labels[`${prefix}entrypoints`] ?? "").split(",");
			const https =
				labels[`${prefix}tls`] === "true" ||
				Boolean(labels[`${prefix}tls.certresolver`]) ||
				entrypoints.some((entry) => entry.trim() === "websecure");
			const gated = (labels[`${prefix}middlewares`] ?? "")
				.toLowerCase()
				.includes("auth");
			const { hosts, path } = hostsInRule(rule);
			for (const host of hosts) {
				const current = found.get(host);
				// A router for the whole site beats one for an API path on the same host
				// (NetBird's server answers /relay and /api; its dashboard answers /).
				if (current && score(current.path, current.https) >= score(path, https))
					continue;
				found.set(host, {
					host,
					https,
					path,
					forwardAuthEnabled: gated,
				});
			}
		}
	}
	return [...found.values()];
};

export const serviceNameOf = (container: ContainerSummary) => {
	const labels = container.Labels ?? {};
	const compose = labels["com.docker.compose.service"];
	if (compose) return compose;
	const swarm = labels["com.docker.swarm.service.name"];
	const namespace = labels["com.docker.stack.namespace"];
	if (swarm) {
		return namespace && swarm.startsWith(`${namespace}_`)
			? swarm.slice(namespace.length + 1)
			: swarm;
	}
	return (container.Names?.[0] ?? container.Id.slice(0, 12)).replace(/^\//, "");
};

const portRank = (port: number) => {
	const index = WEB_PORTS.indexOf(port);
	return index === -1 ? WEB_PORTS.length + port : index;
};

/** HTTP-looking container ports, best first: hinted ports, then common web ports. */
export const httpPorts = (container: ContainerSummary, hinted: number[]) => {
	const exposed = (container.Ports ?? [])
		.filter((port) => port.Type === "tcp" && !NOT_HTTP.has(port.PrivatePort))
		.map((port) => port.PrivatePort)
		.sort((a, b) => portRank(a) - portRank(b));
	return [...new Set([...hinted, ...exposed])];
};

/** Prefers the project's own network, then the default bridge, then dokploy-network. */
export const pickNetwork = (container: ContainerSummary) => {
	const networks = Object.entries(
		container.NetworkSettings?.Networks ?? {},
	).filter(([name, info]) => info.IPAddress && !UNUSABLE_NETWORKS.has(name));
	const rank = (name: string) =>
		name === "dokploy-network" ? 2 : name === "bridge" ? 1 : 0;
	const [best] = networks.sort(([a], [b]) => rank(a) - rank(b));
	return best ? { name: best[0], ip: best[1].IPAddress as string } : undefined;
};

const isLoopback = (ip: string) => ip.startsWith("127.") || ip === "::1";
const isWildcard = (ip: string) => ip === "0.0.0.0" || ip === "::" || ip === "";

/**
 * Container-network and host-published addresses of a service's running
 * containers, ranked: containers a domain points at, then ones named like a
 * web front end, then ones with a common web port, then the rest.
 */
export const containerTargets = (
	containers: ContainerSummary[],
	options: { path: string; hints?: TargetService["hints"] },
) => {
	const path = withPath(options.path);
	// Replicas and the old task of a rolling update serve the same page, so the newest one stands for its service.
	const newest = new Map<string, ContainerSummary>();
	for (const container of containers) {
		if (container.State && container.State !== "running") continue;
		const name = serviceNameOf(container);
		const current = newest.get(name);
		if (!current || (container.Created ?? 0) > (current.Created ?? 0)) {
			newest.set(name, container);
		}
	}
	const running = [...newest.values()];
	const ranked = running
		.map((container) => {
			const name = serviceNameOf(container);
			const hinted = (options.hints ?? [])
				.filter((hint) => !hint.serviceName || hint.serviceName === name)
				.map((hint) => hint.port);
			let ports = httpPorts(container, hinted);
			const webNamed = WEB_NAMES.includes(name.toLowerCase());
			// Images often skip EXPOSE; a front end with no declared port is still worth a try.
			if (ports.length === 0 && (webNamed || running.length === 1))
				ports = GUESSED_PORTS;
			const tier =
				hinted.length > 0
					? 0
					: webNamed
						? 1
						: ports.some((port) => WEB_PORTS.includes(port))
							? 2
							: 3;
			return { container, name, ports, tier };
		})
		.filter((entry) => entry.ports.length > 0)
		.sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name));

	const internal: PreviewTarget[] = [];
	const published: PreviewTarget[] = [];
	for (const { container, name, ports } of ranked) {
		const network = pickNetwork(container);
		const suffix = path === "/" ? "" : path;
		if (network) {
			for (const port of ports.slice(0, PORTS_PER_CONTAINER)) {
				const scheme = HTTPS_PORTS.has(port) ? "https" : "http";
				internal.push({
					url: `${scheme}://${network.ip}:${port}${path}`,
					label: `${name}:${port}${suffix}`,
					source: "container",
					network: network.name,
					port,
				});
			}
		}
		for (const binding of container.Ports ?? []) {
			if (
				binding.Type !== "tcp" ||
				!binding.PublicPort ||
				!ports.includes(binding.PrivatePort) ||
				isLoopback(binding.IP ?? "") ||
				((binding.IP ?? "").includes(":") && !isWildcard(binding.IP ?? ""))
			) {
				continue;
			}
			const scheme = HTTPS_PORTS.has(binding.PrivatePort) ? "https" : "http";
			const wildcard = isWildcard(binding.IP ?? "");
			const host = wildcard ? "host.docker.internal" : binding.IP;
			published.push({
				url: `${scheme}://${host}:${binding.PublicPort}${path}`,
				label: wildcard
					? `host:${binding.PublicPort}${suffix}`
					: `${scheme}://${binding.IP}:${binding.PublicPort}${path}`,
				source: "host-port",
				port: binding.PublicPort,
			});
		}
	}
	const seen = new Set<string>();
	return [...internal, ...published].filter(
		(target) => !seen.has(target.url) && seen.add(target.url),
	);
};

const labelFilters = (service: TargetService) => {
	if (service.kind === "application") {
		return [`com.docker.swarm.service.name=${service.appName}`];
	}
	// A compose service can be switched between compose and stack, so look for both.
	return [
		`com.docker.compose.project=${service.appName}`,
		`com.docker.stack.namespace=${service.appName}`,
	];
};

export const listServiceContainers = async (
	service: TargetService,
	client: ContainerLister = docker as unknown as ContainerLister,
) => {
	const found = new Map<string, ContainerSummary>();
	for (const label of labelFilters(service)) {
		const containers = await client.listContainers({
			filters: JSON.stringify({ label: [label], status: ["running"] }),
		});
		for (const container of containers) found.set(container.Id, container);
	}
	return [...found.values()];
};

/**
 * Every address a preview of the service may be taken from, best first.
 * Domains lead (Dokploy's, then ones from the containers' Traefik labels),
 * except ones behind forward auth, which would only show a login page and so
 * go after the containers. Remote servers' containers are
 * out of reach of this host's Docker, so they only get their domains.
 */
export const discoverTargets = async (
	service: TargetService,
	options: { path: string; remote: boolean; client?: ContainerLister },
) => {
	let listed: ContainerSummary[] = [];
	if (!options.remote) {
		listed = await listServiceContainers(service, options.client).catch(
			() => [],
		);
	}
	const domains = domainTargets(
		[...service.domains, ...labelDomains(listed)],
		options.path,
	);
	const open = domains.filter((target) => !target.gated);
	const gated = domains.filter((target) => target.gated);
	const containers = containerTargets(listed, {
		path: options.path,
		hints: service.hints,
	});
	const strip = ({
		gated: _,
		...target
	}: PreviewTarget & { gated?: boolean }) => target;
	return {
		targets: [...open, ...containers, ...gated]
			.map(strip)
			.slice(0, MAX_TARGETS),
		containers: listed.length,
	};
};

/** "Nothing answered at shop.example.com or over HTTP on ports 3000, 8080". */
export const describeUnreachable = (targets: PreviewTarget[]) => {
	const hosts = [
		...new Set(
			targets
				.filter((t) => t.source === "domain")
				.map((t) => new URL(t.url).host),
		),
	];
	const ports = [
		...new Set(
			targets
				.filter((t) => t.source !== "domain" && t.port)
				.map((t) => t.port as number),
		),
	].sort((a, b) => a - b);
	const parts = [];
	if (hosts.length > 0) parts.push(`at ${hosts.join(", ")}`);
	if (ports.length > 0) {
		parts.push(
			`over HTTP on port${ports.length === 1 ? "" : "s"} ${ports.join(", ")}`,
		);
	}
	return `Nothing answered ${parts.join(" or ") || "over HTTP"}`;
};
