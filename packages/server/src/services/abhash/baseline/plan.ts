import type {
	BaselineDrift,
	BaselinePiece,
	BaselineStep,
	KeptPort,
} from "../../../db/schema";
import { CGNAT_RANGE, cidrContains, meshSubnetFromIp } from "../firewall/cidr";
import type { CompiledRule } from "../firewall/compile";
import type { Discovery } from "./scripts";

// Client ports a server listens on for its own replies, never a service.
const CLIENT_UDP_PORTS = new Set([68, 546]);

const isLoopback = (address: string) =>
	address.startsWith("127.") ||
	address === "::1" ||
	address.startsWith("::ffff:127.") ||
	address === "localhost";

const covers = (rule: CompiledRule, protocol: string, port: number) => {
	const [start, end] = rule.port.split(":").map(Number);
	return (
		rule.from === "any" &&
		rule.protocol === protocol &&
		(rule.action === "allow" || rule.action === "limit") &&
		(start ?? 0) <= port &&
		port <= (end ?? start ?? 0)
	);
};

/**
 * The ports that are open and in use before the baseline first runs, so the
 * update closes none of them. A host port only counts when ufw lets it in
 * today: with ufw already on and denying by default, the owner's own rules
 * decide, and they stay. Published container ports bypass ufw, so they always
 * count. Anything the compiled rules already leave open to everyone is left
 * out, since nothing would change for it.
 */
export const computeKept = (
	discovery: Discovery,
	rules: CompiledRule[],
	now: string,
	/** The organization's mesh ranges; CGNAT always counts. */
	meshRanges: string[] = [],
): KeptPort[] => {
	const ranges = [...new Set([CGNAT_RANGE, ...meshRanges])];
	const isMesh = (address: string) =>
		ranges.some((range) => cidrContains(range, address));
	const inputOpen =
		discovery.ufw !== "active" || discovery.ufwDefaultIncoming === "allow";
	const kept = new Map<string, KeptPort>();
	const add = (entry: Omit<KeptPort, "keptAt">) => {
		if (rules.some((rule) => covers(rule, entry.protocol, entry.port))) return;
		const key = `${entry.protocol}:${entry.port}`;
		const existing = kept.get(key);
		// A port reachable from anywhere stays that way, even if one listener
		// only binds the mesh address.
		if (existing && (existing.scope === "any" || entry.scope !== "any")) return;
		kept.set(key, { ...entry, keptAt: now });
	};
	for (const listener of discovery.listeners) {
		if (isLoopback(listener.address)) continue;
		if (listener.protocol === "udp" && CLIENT_UDP_PORTS.has(listener.port)) {
			continue;
		}
		// docker-proxy is a published container port. dockerd's own sockets
		// (its API, Swarm's 2377 and 7946) are host listeners like any other.
		const docker = listener.process === "docker-proxy";
		if (!docker && !inputOpen) continue;
		add({
			protocol: listener.protocol,
			port: listener.port,
			chain: docker ? "docker" : "input",
			scope: isMesh(listener.address) ? "mesh" : "any",
			process: listener.process,
		});
	}
	for (const published of discovery.published) {
		if (isLoopback(published.address)) continue;
		add({
			protocol: published.protocol,
			port: published.port,
			chain: "docker",
			scope: isMesh(published.address) ? "mesh" : "any",
			process: published.container,
		});
	}
	return [...kept.values()].sort(
		(a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol),
	);
};

/** Adds newly found ports to the stored list without undoing a choice already made. */
export const mergeKept = (stored: KeptPort[], found: KeptPort[]) => {
	const key = (entry: KeptPort) => `${entry.protocol}:${entry.port}`;
	const known = new Set(stored.map(key));
	return [...stored, ...found.filter((entry) => !known.has(key(entry)))];
};

/**
 * The host Dokploy runs on has no server row, so its rules are built here:
 * SSH, web traffic, and Swarm only from the servers Dokploy manages.
 */
export const hostRules = (input: {
	sshPort: number;
	meshSubnet: string | null;
	swarmPeers: string[];
}): CompiledRule[] => {
	const rules: CompiledRule[] = [
		{
			chain: "input",
			action: input.meshSubnet ? "allow" : "limit",
			protocol: "tcp",
			port: String(input.sshPort),
			from: input.meshSubnet ?? "any",
			comment: input.meshSubnet ? "SSH from the mesh" : "SSH (rate limited)",
			origin: "auto:ssh",
		},
		{
			chain: "input",
			action: "allow",
			protocol: "tcp",
			port: "80",
			from: "any",
			comment: "HTTP",
			origin: "auto:web",
		},
		{
			chain: "input",
			action: "allow",
			protocol: "tcp",
			port: "443",
			from: "any",
			comment: "HTTPS",
			origin: "auto:web-tls",
		},
	];
	for (const peer of input.swarmPeers) {
		for (const [protocol, ports] of [
			["tcp", ["2377", "7946"]],
			["udp", ["7946", "4789"]],
		] as const) {
			for (const port of ports) {
				rules.push({
					chain: "input",
					action: "allow",
					protocol,
					port,
					from: peer,
					comment: "Docker Swarm between servers",
					origin: "auto:swarm",
				});
			}
		}
	}
	return rules;
};

export const meshSubnetOf = (meshIp: string | null) => meshSubnetFromIp(meshIp);

export type BaselineExpectation = {
	firewallHash: string | null;
	sshd: string | null;
	sysctl: string | null;
	fail2ban: boolean;
	updates: boolean;
};

const PIECE_LABEL: Record<BaselinePiece, string> = {
	firewall: "Firewall",
	ssh: "SSH settings",
	fail2ban: "fail2ban",
	updates: "Automatic security updates",
	sysctl: "Kernel network settings",
};

export const pieceLabel = (piece: BaselinePiece) => PIECE_LABEL[piece];

/** What changed by hand since the baseline was applied, piece by piece. */
export const compareDrift = (
	live: Record<string, string>,
	expected: BaselineExpectation,
): BaselineDrift["changed"] => {
	const changed: BaselineDrift["changed"] = [];
	if (expected.firewallHash) {
		if (live.UFW !== "active") {
			changed.push({ piece: "firewall", detail: "ufw was turned off" });
		} else if (live.FW_HASH !== expected.firewallHash) {
			changed.push({
				piece: "firewall",
				detail: "Dokploy's firewall rules were changed",
			});
		}
	}
	if (expected.sshd && live.SSHD !== expected.sshd) {
		changed.push({
			piece: "ssh",
			detail:
				live.SSHD === "none"
					? "The SSH drop-in was removed"
					: "The SSH drop-in was edited",
		});
	}
	if (expected.sysctl && live.SYSCTL !== expected.sysctl) {
		changed.push({
			piece: "sysctl",
			detail:
				live.SYSCTL === "none"
					? "The kernel settings file was removed"
					: "The kernel settings file was edited",
		});
	}
	if (expected.fail2ban && live.F2B !== "active") {
		changed.push({ piece: "fail2ban", detail: "fail2ban isn't running" });
	}
	if (expected.updates && live.UPDATES !== "on") {
		changed.push({
			piece: "updates",
			detail: "Automatic security updates were turned off",
		});
	}
	return changed;
};

export const resultStatus = (steps: BaselineStep[], rolledBack: boolean) => {
	if (rolledBack) return "failed" as const;
	const failed = steps.filter((step) => step.status === "failed").length;
	if (failed === 0) return "applied" as const;
	return failed === steps.length ? ("failed" as const) : ("partial" as const);
};
