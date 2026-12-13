import {
	type ContainerSummary,
	listServiceContainers,
	type TargetService,
} from "../previews/targets";
import { activeProvider, clientFor } from "./service";
import type { MeshProxy } from "./types";

/** A domain the mesh's reverse proxy serves from one of a service's containers. */
export type PublishedDomain = {
	domain: string;
	url: string;
	/** Visitors sign in at the proxy before they see the page. */
	gated: boolean;
	/** Only reachable from inside the mesh. */
	private: boolean;
	/** What the proxy forwards to, e.g. "172.20.0.4:3000". */
	target: string;
};

const LOCAL_HOSTS = ["127.0.0.1", "localhost", "host.docker.internal"];
const isWildcard = (ip: string | undefined) =>
	!ip || ip === "0.0.0.0" || ip === "::";

/**
 * The proxy services whose target is one of these containers: its address on
 * a Docker network and a port it listens on, or this host's address and a
 * port the container publishes there.
 */
export const matchPublished = (
	proxies: MeshProxy[],
	containers: ContainerSummary[],
	hostAddresses: string[],
): PublishedDomain[] => {
	const hosts = new Set([...LOCAL_HOSTS, ...hostAddresses]);
	const matches = new Map<string, PublishedDomain>();
	for (const proxy of proxies) {
		if (!proxy.enabled || !proxy.domain) continue;
		for (const target of proxy.targets) {
			if (!target.enabled || !target.host) continue;
			if (target.protocol !== "http" && target.protocol !== "https") continue;
			const host = target.host;
			const served = containers.some((container) => {
				const ips = Object.values(container.NetworkSettings?.Networks ?? {})
					.map((network) => network.IPAddress)
					.filter(Boolean);
				const ports = container.Ports ?? [];
				if (ips.includes(host)) {
					return (
						ports.length === 0 ||
						ports.some((port) => port.PrivatePort === target.port)
					);
				}
				return ports.some(
					(port) =>
						port.Type === "tcp" &&
						port.PublicPort === target.port &&
						(port.IP === host || (isWildcard(port.IP) && hosts.has(host))),
				);
			});
			if (!served || matches.has(proxy.domain)) continue;
			matches.set(proxy.domain, {
				domain: proxy.domain,
				url: `https://${proxy.domain}${target.path && target.path !== "/" ? target.path : "/"}`,
				gated: proxy.gated,
				private: proxy.private,
				target: `${host}:${target.port}`,
			});
		}
	}
	return [...matches.values()];
};

const PROXIES_TTL_MS = 60_000;
const recentProxies = new Map<
	string,
	{ at: number; proxies: MeshProxy[]; hostAddresses: string[] }
>();

/**
 * What the organization's NetBird reverse proxy publishes from this service,
 * or nothing when NetBird isn't the active mesh or can't be read. Proxy
 * listings are reused for a minute, since the Domains tab asks per service.
 */
export const publishedDomains = async (
	organizationId: string,
	service: TargetService,
): Promise<PublishedDomain[]> => {
	try {
		const row = await activeProvider(organizationId);
		if (row?.kind !== "netbird") return [];
		let cached = recentProxies.get(row.id);
		if (!cached || Date.now() - cached.at > PROXIES_TTL_MS) {
			const client = await clientFor(row);
			if (!client.listProxies) return [];
			const [proxies, peers] = await Promise.all([
				client.listProxies(),
				row.controlPeerId ? client.listPeers().catch(() => []) : [],
			]);
			cached = {
				at: Date.now(),
				proxies,
				hostAddresses: peers
					.filter((peer) => peer.id === row.controlPeerId)
					.map((peer) => peer.ip),
			};
			recentProxies.set(row.id, cached);
		}
		if (cached.proxies.length === 0) return [];
		const containers = await listServiceContainers(service);
		return matchPublished(cached.proxies, containers, cached.hostAddresses);
	} catch {
		return [];
	}
};
