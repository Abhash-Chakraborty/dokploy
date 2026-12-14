import { isIP } from "node:net";
import { cidrContains, cidrOverlaps, meshSubnetFromIp } from "./cidr";
import type { CompiledRule } from "./compile";

/**
 * Reachability checks around a firewall apply. Until v0.54.9 a closed
 * published port also dropped container-to-container traffic on the same
 * port number, and nothing noticed until a keep-alive connection broke a day
 * later. These pure helpers turn what a server reports into a snapshot, and
 * two snapshots into the list of things an apply broke.
 */

/** Networks whose containers never talk to each other by design. */
const SKIPPED_NETWORKS = new Set(["bridge", "docker_gwbridge", "host", "none"]);

export const PROBE_LIMITS = {
	perNetwork: 40,
	internal: 240,
	networks: 20,
	published: 64,
	timeoutSeconds: 2,
};

/** An image with busybox `nc`, pulled once only when no busybox or alpine is there. */
export const FALLBACK_PROBE_IMAGE = "alpine:3.20";

export type InventoryContainer = {
	name: string;
	networkMode: string;
	/** network name -> address on it */
	networks: Record<string, string>;
	published: {
		containerPort: number;
		protocol: string;
		hostIp: string;
		hostPort: number;
	}[];
	exposed: { port: number; protocol: string }[];
	/** TCP ports listening on a non-loopback address inside the container. */
	listening: number[];
};

export type Inventory = {
	containers: InventoryContainer[];
	bridgeNetworks: string[];
	/** Swarm services publishing through the ingress mesh. */
	services: { name: string; hostPort: number; protocol: string }[];
	image: string | null;
	docker: boolean;
};

const words = (value: string | undefined) =>
	(value ?? "").split(/\s+/).filter(Boolean);

const portNumber = (value: string | undefined) => {
	if (!value || !/^\d{1,5}$/.test(value)) return null;
	const port = Number(value);
	return port > 0 && port < 65536 ? port : null;
};

/** Reads the output of inventoryScript(). Lines it does not know are ignored. */
export const parseInventory = (stdout: string): Inventory => {
	const inventory: Inventory = {
		containers: [],
		bridgeNetworks: [],
		services: [],
		image: null,
		docker: !stdout.includes("NODOCKER"),
	};
	for (const line of stdout.split("\n")) {
		const parts = line.trimEnd().split("|");
		const kind = parts[0];
		if (kind === "C" && parts.length >= 8) {
			const [, name, networkMode, nets, pubs, exposed, listening] = parts;
			const networks: Record<string, string> = {};
			for (const entry of words(nets)) {
				const at = entry.lastIndexOf("=");
				const net = entry.slice(0, at);
				const address = entry.slice(at + 1);
				if (at > 0 && isIP(address)) networks[net] = address;
			}
			const published: InventoryContainer["published"] = [];
			for (const entry of words(pubs)) {
				const [spec, hostIp, hostPortText] = entry.split("@");
				const [portText, protocol] = (spec ?? "").split("/");
				const containerPort = portNumber(portText);
				const hostPort = portNumber(hostPortText);
				if (containerPort && hostPort && protocol && hostIp !== undefined) {
					published.push({ containerPort, protocol, hostIp, hostPort });
				}
			}
			inventory.containers.push({
				name: name as string,
				networkMode: networkMode as string,
				networks,
				published,
				exposed: words(exposed).flatMap((entry) => {
					const [portText, protocol] = entry.split("/");
					const port = portNumber(portText);
					return port && protocol ? [{ port, protocol }] : [];
				}),
				listening: [
					...new Set(
						words(listening).flatMap((entry) => {
							const port = portNumber(entry);
							return port ? [port] : [];
						}),
					),
				],
			});
		} else if (kind === "N" && parts[1]) {
			inventory.bridgeNetworks.push(parts[1]);
		} else if (kind === "S" && parts[1]) {
			// "*:30000->3000/tcp, *:8443->443/tcp"
			for (const entry of (parts[2] ?? "").split(",")) {
				const match = /:(\d+)->\d+\/(tcp|udp)/.exec(entry.trim());
				const hostPort = portNumber(match?.[1]);
				if (match && hostPort) {
					inventory.services.push({
						name: parts[1],
						hostPort,
						protocol: match[2] as string,
					});
				}
			}
		} else if (kind === "I") {
			inventory.image = parts[1]?.trim() || null;
		}
	}
	return inventory;
};

export type InternalTarget = {
	network: string;
	container: string;
	address: string;
	port: number;
};

/**
 * Which container ports to try from a throwaway container on each network:
 * what the container listens on, else what its image exposes. The default
 * bridge and docker_gwbridge are left out (containers there are not meant
 * to reach each other), and so are networks with a single container.
 */
export const planInternalProbes = (
	inventory: Inventory,
	limits = PROBE_LIMITS,
): InternalTarget[] => {
	const targets: InternalTarget[] = [];
	const networks = inventory.bridgeNetworks
		.filter((name) => !SKIPPED_NETWORKS.has(name))
		.sort()
		.slice(0, limits.networks);
	for (const network of networks) {
		const members = inventory.containers.filter(
			(container) =>
				container.networks[network] &&
				!/^(host|none|container:)/.test(container.networkMode),
		);
		if (members.length < 2) continue;
		const forNetwork: InternalTarget[] = [];
		for (const container of members.sort((a, b) =>
			a.name.localeCompare(b.name),
		)) {
			const ports = container.listening.length
				? container.listening
				: container.exposed
						.filter((entry) => entry.protocol === "tcp")
						.map((entry) => entry.port);
			for (const port of [...new Set(ports)].sort((a, b) => a - b)) {
				forNetwork.push({
					network,
					container: container.name,
					address: container.networks[network] as string,
					port,
				});
			}
		}
		targets.push(...forNetwork.slice(0, limits.perNetwork));
	}
	return targets.slice(0, limits.internal);
};

export type PublishedTarget = {
	/** Where Dokploy connects to. */
	address: string;
	port: number;
	/** "public" for 0.0.0.0 or the public address, "mesh" for a mesh or private bind. */
	scope: "public" | "mesh";
	/** The address Docker bound, for the expectation of a mesh bind. */
	hostIp: string;
	owners: string[];
};

const isLoopback = (address: string) =>
	address.startsWith("127.") || address === "::1";

/**
 * Published TCP ports Dokploy can try from outside the server. A port bound
 * to every address is tried on the public address; one bound to a mesh or
 * private address is tried there. Loopback binds and UDP are left out.
 */
export const planPublishedProbes = (
	inventory: Inventory,
	publicIp: string | null,
	limits = PROBE_LIMITS,
): PublishedTarget[] => {
	const byKey = new Map<string, PublishedTarget>();
	const add = (hostIp: string, port: number, owner: string) => {
		let address: string;
		let scope: PublishedTarget["scope"];
		if (hostIp === "" || hostIp === "0.0.0.0" || hostIp === publicIp) {
			if (!publicIp) return;
			address = publicIp;
			scope = "public";
		} else if (isIP(hostIp) === 4 && !isLoopback(hostIp)) {
			address = hostIp;
			scope = "mesh";
		} else {
			// IPv6 and loopback binds can't be tried from Dokploy.
			return;
		}
		const key = `${address}:${port}`;
		const existing = byKey.get(key);
		if (existing) {
			if (!existing.owners.includes(owner)) existing.owners.push(owner);
			return;
		}
		byKey.set(key, { address, port, scope, hostIp, owners: [owner] });
	};
	for (const container of inventory.containers) {
		for (const entry of container.published) {
			if (entry.protocol !== "tcp") continue;
			add(entry.hostIp, entry.hostPort, container.name);
		}
	}
	for (const service of inventory.services) {
		if (service.protocol !== "tcp") continue;
		add("0.0.0.0", service.hostPort, service.name);
	}
	return [...byKey.values()]
		.sort((a, b) => a.port - b.port || a.address.localeCompare(b.address))
		.slice(0, limits.published);
};

export type InternalResult = InternalTarget & { ok: boolean };
export type PublishedState = "open" | "refused" | "timeout" | "error";
export type PublishedResult = PublishedTarget & { state: PublishedState };

export type Snapshot = {
	takenAt: string;
	internal: InternalResult[];
	published: PublishedResult[];
	/** Why part of the snapshot could not be taken, if it couldn't. */
	notes: string[];
};

/** Reads `P|<network>|OK|FAIL <address>:<port>` lines from probeScript(). */
export const parseInternalProbes = (
	stdout: string,
	targets: InternalTarget[],
): InternalResult[] => {
	const seen = new Map<string, boolean>();
	for (const line of stdout.split("\n")) {
		const match = /^P\|([^|]+)\|(OK|FAIL) (\S+):(\d+)$/.exec(line.trim());
		if (match)
			seen.set(`${match[1]}|${match[3]}:${match[4]}`, match[2] === "OK");
	}
	return targets.map((target) => ({
		...target,
		// A probe that never reported (the container could not start, or
		// timed out) is not a pass.
		ok: seen.get(`${target.network}|${target.address}:${target.port}`) ?? false,
	}));
};

const portMatches = (rulePort: string, port: number) => {
	const [low, high] = rulePort.split(":").map(Number);
	if (low === undefined || Number.isNaN(low)) return false;
	return high === undefined ? low === port : port >= low && port <= high;
};

/**
 * Whether the rules leave a published port open to a given client, read the
 * way renderDockerChain writes them: the first rule whose source matches
 * decides, and a port that any rule allows is closed to everyone else.
 */
export const expectedState = (
	rules: CompiledRule[],
	target: Pick<PublishedTarget, "port" | "scope" | "hostIp">,
	proberIp: string | null,
): "open" | "closed" | "unknown" => {
	const forPort = rules.filter(
		(rule) =>
			rule.chain === "docker" &&
			rule.protocol === "tcp" &&
			portMatches(rule.port, target.port),
	);
	if (forPort.length === 0) return "open";
	const meshRange =
		target.scope === "mesh" ? meshSubnetFromIp(target.hostIp) : null;
	if (target.scope === "public" && !proberIp) return "unknown";
	for (const rule of forPort) {
		const matches =
			target.scope === "public"
				? // Traffic from the internet never arrives on a mesh interface.
					!rule.interface &&
					(rule.from === "any" || cidrContains(rule.from, proberIp as string))
				: rule.from === "any" ||
					(meshRange !== null && cidrOverlaps(rule.from, meshRange));
		if (matches)
			return rule.action === "allow" || rule.action === "limit"
				? "open"
				: "closed";
	}
	return forPort.some(
		(rule) => rule.action === "allow" || rule.action === "limit",
	)
		? "closed"
		: "open";
};

export type Finding = {
	kind: "internal-lost" | "published-closed" | "published-exposed";
	message: string;
	container: string;
	port: number;
	network?: string;
	address?: string;
};

const ownerText = (owners: string[]) =>
	owners.length > 2
		? `${owners.slice(0, 2).join(", ")} and ${owners.length - 2} more`
		: owners.join(", ");

/**
 * What an apply broke. Only things that worked before count: a probe that
 * already failed, or a container that went away in between, says nothing
 * about the firewall. `warnings` are problems the new rules did not cause
 * but should have fixed, like a port that was open and still is although
 * the rules close it; they are reported, never rolled back over.
 */
export const diffSnapshots = (
	before: Snapshot,
	after: Snapshot,
	rules: CompiledRule[],
	proberIp: string | null,
): { regressions: Finding[]; warnings: Finding[] } => {
	const regressions: Finding[] = [];
	const warnings: Finding[] = [];
	const internalKey = (entry: InternalTarget) =>
		`${entry.network}|${entry.container}|${entry.port}`;
	const afterInternal = new Map(
		after.internal.map((entry) => [internalKey(entry), entry]),
	);
	for (const entry of before.internal) {
		if (!entry.ok) continue;
		const now = afterInternal.get(internalKey(entry));
		if (now && !now.ok) {
			regressions.push({
				kind: "internal-lost",
				container: entry.container,
				port: entry.port,
				network: entry.network,
				message: `${entry.container}:${entry.port} can no longer be reached from other containers on ${entry.network}`,
			});
		}
	}
	const publishedKey = (entry: PublishedTarget) =>
		`${entry.address}:${entry.port}`;
	const beforePublished = new Map(
		before.published.map((entry) => [publishedKey(entry), entry]),
	);
	for (const now of after.published) {
		const was = beforePublished.get(publishedKey(now));
		if (!was) continue;
		const expected = expectedState(rules, now, proberIp);
		const where = `${now.scope === "public" ? "the public address" : now.address} port ${now.port} (${ownerText(now.owners)})`;
		if (was.state === "open" && now.state !== "open" && expected !== "closed") {
			regressions.push({
				kind: "published-closed",
				container: now.owners[0] ?? "",
				port: now.port,
				address: now.address,
				message: `${where} answered before the apply and does not now (${now.state})`,
			});
		} else if (now.state === "open" && expected === "closed") {
			const finding: Finding = {
				kind: "published-exposed",
				container: now.owners[0] ?? "",
				port: now.port,
				address: now.address,
				message: `${where} should be blocked from Dokploy's address but answers`,
			};
			if (was.state !== "open") regressions.push(finding);
			else warnings.push(finding);
		}
	}
	return { regressions, warnings };
};

/**
 * Keeps only what failed in both checks after the apply, so one slow
 * container answering late can't roll a good ruleset back.
 */
export const confirmedRegressions = (first: Finding[], second: Finding[]) => {
	const key = (finding: Finding) =>
		`${finding.kind}|${finding.network ?? finding.address ?? ""}|${finding.container}|${finding.port}`;
	const again = new Set(second.map(key));
	return first.filter((finding) => again.has(key(finding)));
};

export type CheckOutcome =
	"passed" | "rolled-back" | "applied-anyway" | "not-checked" | "audit";

export const decideApply = (
	regressions: Finding[],
	force: boolean,
): CheckOutcome =>
	regressions.length === 0
		? "passed"
		: force
			? "applied-anyway"
			: "rolled-back";

/** One line for lastError and the job log, naming what broke. */
export const describeRegressions = (regressions: Finding[], limit = 4) => {
	const shown = regressions.slice(0, limit).map((finding) => finding.message);
	const more = regressions.length - shown.length;
	return `${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
};

export type ReachabilityReport = {
	outcome: CheckOutcome;
	checkedAt: string;
	regressions: Finding[];
	warnings: Finding[];
	probes: { internal: number; published: number };
	notes: string[];
};

/**
 * Problems a single snapshot shows without an apply to compare against:
 * container ports listening on every address that their own network can't
 * reach, and published ports in a different state than the rules say.
 */
export const auditSnapshot = (
	snapshot: Snapshot,
	inventory: Inventory,
	rules: CompiledRule[],
	proberIp: string | null,
): Finding[] => {
	const findings: Finding[] = [];
	for (const entry of snapshot.internal) {
		if (entry.ok) continue;
		const container = inventory.containers.find(
			(candidate) => candidate.name === entry.container,
		);
		// Only a port the container really listens on is a finding; an
		// exposed port nothing listens on fails for reasons of its own.
		if (!container?.listening.includes(entry.port)) continue;
		findings.push({
			kind: "internal-lost",
			container: entry.container,
			port: entry.port,
			network: entry.network,
			message: `${entry.container}:${entry.port} listens but can't be reached from other containers on ${entry.network}`,
		});
	}
	for (const entry of snapshot.published) {
		const expected = expectedState(rules, entry, proberIp);
		const where = `${entry.scope === "public" ? "the public address" : entry.address} port ${entry.port} (${ownerText(entry.owners)})`;
		if (entry.state === "open" && expected === "closed") {
			findings.push({
				kind: "published-exposed",
				container: entry.owners[0] ?? "",
				port: entry.port,
				address: entry.address,
				message: `${where} should be blocked from Dokploy's address but answers`,
			});
		} else if (
			entry.state === "timeout" &&
			expected === "open" &&
			entry.scope === "public"
		) {
			// Refused means nothing listens; a timeout means something drops it.
			// Mesh binds are left out: the mesh's own policy may stop Dokploy.
			findings.push({
				kind: "published-closed",
				container: entry.owners[0] ?? "",
				port: entry.port,
				address: entry.address,
				message: `${where} should be open but the connection times out`,
			});
		}
	}
	return findings;
};

/**
 * Lists running containers, their networks, published and exposed ports,
 * and the TCP ports each listens on inside its own network namespace. Only
 * reads; runs as root for nsenter.
 */
export const inventoryScript = () => `set -u
command -v docker >/dev/null 2>&1 || { echo NODOCKER; exit 0; }
IDS=$(docker ps -q --no-trunc)
if [ -n "$IDS" ]; then
docker inspect -f '{{.Name}}|{{.State.Pid}}|{{.HostConfig.NetworkMode}}|{{range $n,$c := .NetworkSettings.Networks}}{{$n}}={{$c.IPAddress}} {{end}}|{{range $p,$b := .NetworkSettings.Ports}}{{range $b}}{{$p}}@{{.HostIp}}@{{.HostPort}} {{end}}{{end}}|{{range $p,$v := .Config.ExposedPorts}}{{$p}} {{end}}' $IDS | while IFS='|' read -r name pid mode nets pubs exposed; do
	ports=""
	case "$mode" in host|none|container:*) ;; *)
		if [ "$pid" -gt 0 ] 2>/dev/null && command -v nsenter >/dev/null 2>&1; then
			ports=$(nsenter -t "$pid" -n ss -ltnH 2>/dev/null | awk '{print $4}' | grep -v -E '^(127\\.|\\[::1\\]|::1)' | sed 's/.*://' | sort -un | tr '\\n' ' ')
		fi;;
	esac
	echo "C|\${name#/}|$mode|$nets|$pubs|$exposed|$ports|"
done
fi
docker network ls --filter driver=bridge --format '{{.Name}}' | while read -r n; do echo "N|$n"; done
if docker info --format '{{.Swarm.ControlAvailable}}' 2>/dev/null | grep -q true; then
	docker service ls --format '{{.Name}}|{{.Ports}}' 2>/dev/null | while IFS='|' read -r s p; do [ -n "$p" ] && echo "S|$s|$p"; done
fi
echo "I|$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '^(busybox|alpine):' | grep -v '<none>' | head -1)"
echo END
`;

const SAFE_NETWORK = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const SAFE_IMAGE = /^[a-z0-9][a-z0-9._/-]*(:[A-Za-z0-9._-]+)?$/;

/**
 * Tries every target from a throwaway container on its network: busybox
 * `nc -z` with a short timeout, all at once, a few networks at a time. The
 * container has no capabilities, a read-only root and is removed after.
 */
export const probeScript = (
	targets: InternalTarget[],
	image: string | null,
	timeoutSeconds = PROBE_LIMITS.timeoutSeconds,
) => {
	const useImage = image ?? FALLBACK_PROBE_IMAGE;
	if (!SAFE_IMAGE.test(useImage)) {
		throw new Error(`Refusing to probe with image "${useImage}"`);
	}
	const byNetwork = new Map<string, string[]>();
	for (const target of targets) {
		if (!SAFE_NETWORK.test(target.network)) continue;
		if (isIP(target.address) !== 4) continue;
		const list = byNetwork.get(target.network) ?? [];
		list.push(`${target.address}:${Math.trunc(target.port)}`);
		byNetwork.set(target.network, list);
	}
	const calls = [...byNetwork.entries()].map(
		([network, list], index) =>
			`probe '${network}' ${list.join(" ")} &${(index + 1) % 6 === 0 ? "\nwait" : ""}`,
	);
	return `set -u
IMG='${useImage}'
${image ? "" : `docker image inspect "$IMG" >/dev/null 2>&1 || docker pull -q "$IMG" >/dev/null 2>&1 || { echo NOIMAGE; exit 0; }`}
probe() {
	net=$1; shift
	timeout 25 docker run --rm --pull never --network "$net" --log-driver none --cap-drop ALL --security-opt no-new-privileges --read-only --memory 32m --label dokploy.fwcheck=1 --entrypoint sh "$IMG" -c 'for t in "$@"; do ( if nc -z -w ${timeoutSeconds} "\${t%:*}" "\${t##*:}" </dev/null >/dev/null 2>&1; then echo "OK $t"; else echo "FAIL $t"; fi ) & done; wait' sh "$@" 2>/dev/null | while read -r line; do echo "P|$net|$line"; done
}
${calls.join("\n")}
wait
echo END
`;
};

/**
 * DOKPLOY-FW carries, before each block, a twin limited to traffic that came
 * in on a Docker bridge (comment ending in ":internal"). It drops exactly
 * what the block below it would, so its packet counter is how many
 * connections from containers on this server the firewall stopped.
 */
export const countersScript = () =>
	`iptables-save -c -t filter 2>/dev/null | grep -- '-A DOKPLOY-FW ' || true
echo END`;

export type InternalCounter = { key: string; port: string; packets: number };

export const parseCounters = (stdout: string) => {
	const counters: InternalCounter[] = [];
	let chainRules = 0;
	for (const line of stdout.split("\n")) {
		const match = /^\[(\d+):\d+\] -A DOKPLOY-FW (.*)$/.exec(line.trim());
		if (!match) continue;
		chainRules += 1;
		const rule = match[2] as string;
		if (!/:internal"/.test(rule)) continue;
		const port = /--ctorigdstport (\S+)/.exec(rule)?.[1] ?? "?";
		const on = /-i (\S+)/.exec(rule)?.[1] ?? "";
		const proto = /-p (\S+)/.exec(rule)?.[1] ?? "tcp";
		counters.push({
			key: `${proto}/${port}@${on}`,
			port: `${port}/${proto}`,
			packets: Number(match[1]),
		});
	}
	return { counters, chainRules, installed: counters.length > 0 };
};

/**
 * New drops since the last check, per port. Counters start again at zero
 * when ufw reloads, so a count below the last one is all new.
 */
export const internalDropDelta = (
	previous: Record<string, number> | null | undefined,
	counters: InternalCounter[],
) => {
	const byPort = new Map<string, number>();
	for (const counter of counters) {
		const last = previous?.[counter.key] ?? 0;
		const added =
			counter.packets >= last ? counter.packets - last : counter.packets;
		if (added > 0)
			byPort.set(counter.port, (byPort.get(counter.port) ?? 0) + added);
	}
	return [...byPort.entries()].map(([port, drops]) => ({ port, drops }));
};
