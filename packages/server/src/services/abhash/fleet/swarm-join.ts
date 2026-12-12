import { quote } from "shell-quote";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";

export type SwarmRole = "worker" | "manager";

/** Runs a shell command on a server; null is the Dokploy host. */
export type SwarmRunner = (
	serverId: string | null,
	command: string,
) => Promise<string>;

export const defaultSwarmRunner: SwarmRunner = async (serverId, command) => {
	const { stdout } = serverId
		? await execAsyncRemote(serverId, command)
		: await execAsync(command);
	return stdout;
};

export type SwarmProbe = {
	state: string;
	isManager: boolean;
	nodes: number;
	clusterId: string;
	nodeId: string;
	services: number;
};

export const SWARM_PROBE_COMMAND =
	"docker info --format '{{.Swarm.LocalNodeState}}|{{.Swarm.ControlAvailable}}|{{.Swarm.Nodes}}|{{if .Swarm.Cluster}}{{.Swarm.Cluster.ID}}{{end}}|{{.Swarm.NodeID}}' && (docker service ls -q 2>/dev/null | wc -l)";

export const parseSwarmProbe = (stdout: string): SwarmProbe => {
	const [info = "", count = "0"] = stdout.trim().split("\n");
	const [state = "", control = "", nodes = "0", clusterId = "", nodeId = ""] =
		info.trim().split("|");
	return {
		state: state.trim() || "inactive",
		isManager: control.trim() === "true",
		nodes: Number.parseInt(nodes, 10) || 0,
		clusterId: clusterId.trim(),
		nodeId: nodeId.trim(),
		services: Number.parseInt(count.trim(), 10) || 0,
	};
};

/** Accepts a host, an IPv4 or IPv6 address, with or without a port. */
export const joinAddress = (address: string) => {
	const value = address.trim();
	if (!value) throw new Error("Enter the manager's address");
	if (!/^[a-z0-9.\-:[\]]+$/i.test(value)) {
		throw new Error(`${value} is not a host name or IP address`);
	}
	if (/^\[.+\]:\d+$/.test(value) || /^[^:]+:\d+$/.test(value)) return value;
	if (value.includes(":")) return `[${value.replace(/^\[|\]$/g, "")}]:2377`;
	return `${value}:2377`;
};

export const buildSwarmJoinCommand = (token: string, address: string) =>
	`docker swarm join --token ${quote([token])} ${joinAddress(address)}`;

/**
 * Why a server can't join as it is, with what to do about it; null when it
 * can. Leaving is only offered for a swarm of one that runs nothing, which
 * is what Dokploy's own server setup leaves behind.
 */
export const joinRefusal = (
	probe: SwarmProbe,
	options: {
		serverName: string;
		managerClusterId: string;
		leaveCurrentSwarm: boolean;
		dokployServices: number;
	},
): string | null => {
	const name = options.serverName;
	if (probe.state === "inactive") return null;
	if (probe.clusterId && probe.clusterId === options.managerClusterId) {
		return `${name} is already a node of this cluster.`;
	}
	if (probe.state !== "active") {
		return `${name} is in the middle of joining a swarm (${probe.state}). On ${name}, run docker swarm leave --force, then try again.`;
	}
	if (!options.leaveCurrentSwarm) {
		return `${name} is already in a swarm. Turn on "Leave its current swarm first", or on ${name} run docker swarm leave --force, then try again.`;
	}
	if (options.dokployServices > 0) {
		return `${name} still runs ${options.dokployServices} Dokploy service${options.dokployServices === 1 ? "" : "s"}. Move them off first with Move all services on the Servers page, then try again.`;
	}
	if (!probe.isManager || probe.nodes > 1) {
		return `${name} is part of a larger swarm. Remove it from that swarm by hand, then try again.`;
	}
	if (probe.services > 0) {
		return `${name}'s swarm runs ${probe.services} service${probe.services === 1 ? "" : "s"} Dokploy doesn't know about. Remove them or leave the swarm by hand, then try again.`;
	}
	return null;
};

export type JoinServerInput = {
	managerServerId: string | null;
	serverId: string;
	serverName: string;
	role: SwarmRole;
	address: string;
	leaveCurrentSwarm: boolean;
	dokployServices: number;
};

export type JoinServerResult = {
	nodeId: string;
	ready: boolean;
	labelled: boolean;
	leftSwarm: boolean;
};

export const managerJoinInfo = async (
	managerServerId: string | null,
	run: SwarmRunner = defaultSwarmRunner,
) => {
	const out = await run(
		managerServerId,
		"docker info --format '{{.Swarm.NodeAddr}}|{{if .Swarm.Cluster}}{{.Swarm.Cluster.ID}}{{end}}|{{.Swarm.ControlAvailable}}'",
	);
	const [address = "", clusterId = "", control = ""] = out.trim().split("|");
	return {
		address: address.trim(),
		clusterId: clusterId.trim(),
		isManager: control.trim() === "true",
	};
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const joinServerToSwarm = async (
	input: JoinServerInput,
	options: {
		run?: SwarmRunner;
		pollMs?: number;
		readyTimeoutMs?: number;
		log?: (line: string) => void;
	} = {},
): Promise<JoinServerResult> => {
	const run = options.run ?? defaultSwarmRunner;
	const log = options.log ?? (() => {});
	if (input.serverId === input.managerServerId) {
		throw new Error("A server can't join its own cluster.");
	}
	const manager = await managerJoinInfo(input.managerServerId, run);
	if (!manager.isManager || !manager.clusterId) {
		throw new Error("The cluster's manager is not a Swarm manager.");
	}

	const probe = parseSwarmProbe(await run(input.serverId, SWARM_PROBE_COMMAND));
	const refusal = joinRefusal(probe, {
		serverName: input.serverName,
		managerClusterId: manager.clusterId,
		leaveCurrentSwarm: input.leaveCurrentSwarm,
		dokployServices: input.dokployServices,
	});
	if (refusal) throw new Error(refusal);

	const token = (
		await run(
			input.managerServerId,
			`docker swarm join-token -q ${quote([input.role])}`,
		)
	).trim();
	if (!token) throw new Error("The manager returned no join token.");

	const leftSwarm = probe.state !== "inactive";
	if (leftSwarm) {
		log(`Leaving the swarm on ${input.serverName}`);
		await run(input.serverId, "docker swarm leave --force");
	}
	log(`Joining ${input.serverName} as a ${input.role}`);
	try {
		await run(input.serverId, buildSwarmJoinCommand(token, input.address));
	} catch (error) {
		const stderr = (error as { stderr?: string }).stderr?.trim();
		throw new Error(
			`${input.serverName} couldn't join: ${stderr || (error instanceof Error ? error.message : String(error))}. Check that it can reach ${joinAddress(input.address)} and that ports 2377, 7946 and 4789 are open between the servers.`,
		);
	}

	const nodeId = (
		await run(input.serverId, "docker info --format '{{.Swarm.NodeID}}'")
	).trim();
	if (!nodeId) throw new Error("The server joined but reported no node id.");

	const pollMs = options.pollMs ?? 2_000;
	const deadline = Date.now() + (options.readyTimeoutMs ?? 60_000);
	let ready = false;
	while (!ready) {
		const state = await run(
			input.managerServerId,
			`docker node inspect --format '{{.Status.State}}' ${quote([nodeId])}`,
		).catch(() => "");
		ready = state.trim() === "ready";
		if (ready || Date.now() >= deadline) break;
		await wait(pollMs);
	}

	let labelled = false;
	if (ready) {
		labelled = await run(
			input.managerServerId,
			`docker node update --label-add dokploy.server=${quote([input.serverId])} ${quote([nodeId])}`,
		).then(
			() => true,
			() => false,
		);
	}
	return { nodeId, ready, labelled, leftSwarm };
};
