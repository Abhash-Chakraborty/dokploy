import { isIP } from "node:net";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashFirewallRule,
	abhashServerBaseline,
	abhashServerFirewall,
	abhashServerMesh,
	abhashServerMeta,
	type KeptPort,
	type MeshKind,
	mariadb,
	mongo,
	mysql,
	postgres,
	type RuleAction,
	type RuleChain,
	type RuleProtocol,
	type RuleSource,
	redis,
	server,
} from "../../../db/schema";
import { isInterfaceName } from "../mesh/interfaces";
import { validateMeshRange } from "../mesh/ranges";
import { activeProvider, serverNetworks } from "../mesh/service";
import type { PathCandidate } from "../ssh/paths";
import { CGNAT_RANGE, cidrContains, cidrOverlaps, isCidr } from "./cidr";

export type CompiledRule = {
	chain: RuleChain;
	action: RuleAction;
	protocol: RuleProtocol;
	port: string;
	/** Already resolved to something ufw understands. */
	from: string;
	/**
	 * The interface the traffic has to arrive on. Only set with several
	 * networks; a rule without it matches every interface, as it always did.
	 */
	interface?: string;
	comment: string;
	/** `auto:<reason>` for a derived rule, `user:<id>` for one you wrote. */
	origin: string;
};

/** Where a rule's traffic comes from: an address, and maybe an interface. */
export type RuleFrom = { from: string; interface?: string };

/** An active network of the organization, for "from this network" rules. */
export type ContextNetwork = {
	providerId: string;
	name: string;
	kind: MeshKind;
	range: string;
	/** The interface its traffic arrives on; null when it isn't known. */
	interface?: string | null;
};

/** One of the server's own networks, for rules scoped to an interface. */
export type ServerNetwork = {
	providerId: string;
	range: string;
	interface: string | null;
};

/** One way Dokploy reaches the server, and the address it comes from. */
export type ControlOrigin = {
	/** "NetBird", "Tailscale", "the public address" … */
	label: string;
	/** Null when unknown: then only a rule from anywhere covers it. */
	address: string | null;
	/**
	 * The interface Dokploy's traffic arrives on over this path: the
	 * network's own. Null or left out when it isn't a network path.
	 */
	interface?: string | null;
};

export type CompileContext = {
	serverId: string;
	organizationId: string;
	/** The organization's "more than one secure network" switch. */
	multiNetwork?: boolean;
	/**
	 * The server's own active networks with their interfaces, preferred
	 * first. Only used when rules are scoped to interfaces.
	 */
	meshNetworks?: ServerNetwork[];
	/** The networks Dokploy connects over, for "from Dokploy" rules. */
	controlNetworks?: string[];
	/** The address Dokploy connects from, so a rule cannot lock it out. */
	controlAddress?: string | null;
	/** The preferred network's range for this server. */
	meshSubnet?: string | null;
	/**
	 * The ranges of every active network the server is on, preferred first.
	 * Left out, it is just `meshSubnet`, which is all one network needs.
	 */
	meshSubnets?: string[];
	/** Ranges "from Dokploy" rules allow, when there are several. */
	controlAddresses?: string[];
	/** The organization's active networks, for per-network sources. */
	networks?: ContextNetwork[];
	/** The mesh clients on the server, for their UDP ports. */
	meshKinds?: MeshKind[];
	/**
	 * Every path Dokploy may connect over, failover ones included. The
	 * lock-out guard refuses rules that cut any of them.
	 */
	origins?: ControlOrigin[];
	sshPort: number;
};

/** The ranges "from the secure network" stands for on this server. */
export const meshSources = (
	context: Pick<CompileContext, "meshSubnet" | "meshSubnets">,
) => {
	const list = context.meshSubnets?.length
		? context.meshSubnets
		: context.meshSubnet
			? [context.meshSubnet]
			: [];
	return [...new Set(list)];
};

const plain = (list: string[]): RuleFrom[] => list.map((from) => ({ from }));

/**
 * Whether rules from a secure network also match its interface. Only with
 * the multi-network switch on and more than one network active: Tailscale
 * and Headscale share 100.64.0.0/10, so a range alone can't tell them apart,
 * and a range alone can be spoofed from another interface. With one network
 * the rules stay exactly as they were, so their hash doesn't change.
 */
export const interfaceScoped = (
	context: Pick<CompileContext, "multiNetwork" | "networks">,
) => context.multiNetwork === true && (context.networks?.length ?? 0) > 1;

/** A server network as a source: its range on its interface, or nothing. */
const networkSource = (network: {
	range: string;
	interface?: string | null;
}): RuleFrom[] => {
	const range = validateMeshRange(network.range);
	// An unknown or invalid interface matches nothing, never every interface.
	if (!range || !isInterfaceName(network.interface)) return [];
	return [{ from: range, interface: network.interface }];
};

const unique = (list: RuleFrom[]) => {
	const seen = new Set<string>();
	return list.filter((entry) => {
		const key = `${entry.interface ?? ""} ${entry.from}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
};

/**
 * "From the secure network": every range the server is on, and with
 * several networks, each on its own interface.
 */
export const meshSourceList = (context: CompileContext): RuleFrom[] => {
	if (interfaceScoped(context) && context.meshNetworks) {
		return unique(context.meshNetworks.flatMap(networkSource));
	}
	return plain(meshSources(context));
};

/** Where "from Dokploy" traffic comes from; empty when nothing is known. */
const controlSources = (context: CompileContext) => {
	if (context.controlAddresses?.length) {
		return [...new Set(context.controlAddresses)];
	}
	if (context.controlAddress) return [context.controlAddress];
	return meshSources(context);
};

const controlSourceList = (context: CompileContext): RuleFrom[] => {
	if (interfaceScoped(context) && context.meshNetworks) {
		const ids = context.controlNetworks ?? [];
		const over = context.meshNetworks.filter((network) =>
			ids.includes(network.providerId),
		);
		if (over.length > 0) return unique(over.flatMap(networkSource));
		// No network path is known: the server's networks, each on its own
		// interface, as "from Dokploy" fell back to the mesh before.
		return meshSourceList(context);
	}
	return plain(controlSources(context));
};

/**
 * One network as a source. With interfaces in play it is the server's own
 * membership, so a network the server isn't in matches nothing here, which
 * is what tells "Tailscale only" from "Headscale only" on the same range.
 */
const networkSourceList = (
	context: CompileContext,
	providerId: string,
): RuleFrom[] => {
	if (interfaceScoped(context)) {
		const own = context.meshNetworks?.find(
			(entry) => entry.providerId === providerId,
		);
		const known = context.networks?.some(
			(entry) => entry.providerId === providerId,
		);
		return own && known ? networkSource(own) : [];
	}
	const network = context.networks?.find(
		(entry) => entry.providerId === providerId,
	);
	const range = validateMeshRange(network?.range);
	return range ? [{ from: range }] : [];
};

/**
 * The addresses a source stands for. An empty list means the rule matches
 * nothing and is left out: a source that cannot be resolved must never
 * widen into "anywhere".
 */
const resolveSource = async (
	source: RuleSource,
	context: CompileContext,
): Promise<RuleFrom[]> => {
	switch (source.kind) {
		case "any":
			return [{ from: "any" }];
		case "cidr":
			return isCidr(source.value) ? [{ from: source.value }] : [];
		case "mesh":
			// A stored network id, even an empty or unknown one, never widens
			// to "any network": it matches that network or nothing.
			return source.providerId !== undefined && source.providerId !== null
				? networkSourceList(context, source.providerId)
				: meshSourceList(context);
		case "control":
			return controlSourceList(context);
		case "group":
			return plain(
				await groupAddresses(context.organizationId, source.groupId),
			);
		default:
			return [];
	}
};

/** Every address the servers of a group can be reached or seen at. */
const groupAddresses = async (organizationId: string, groupId: string) => {
	const members = await db.query.abhashServerMeta.findMany({
		where: and(
			eq(abhashServerMeta.organizationId, organizationId),
			eq(abhashServerMeta.groupId, groupId),
		),
		columns: { serverId: true },
	});
	const ids = members.map((member) => member.serverId);
	if (ids.length === 0) return [];
	const [servers, peers] = await Promise.all([
		db.query.server.findMany({
			where: inArray(server.serverId, ids),
			columns: { ipAddress: true },
		}),
		db.query.abhashServerMesh.findMany({
			where: inArray(abhashServerMesh.serverId, ids),
			columns: { meshIp: true },
		}),
	]);
	const addresses = [
		...servers.map((row) => row.ipAddress),
		...peers.map((row) => row.meshIp),
	].filter((address): address is string => !!address && isCidr(address));
	return [...new Set(addresses)];
};

/** Databases only accept traffic from where their own setting says. */
const databasePorts = async (serverId: string) => {
	const tables = [postgres, mysql, mariadb, mongo, redis] as const;
	const ports: { port: number; name: string }[] = [];
	for (const table of tables) {
		const rows = await db
			.select({
				externalPort: table.externalPort,
				appName: table.appName,
			})
			.from(table)
			.where(and(eq(table.serverId, serverId), isNotNull(table.externalPort)));
		for (const row of rows) {
			if (row.externalPort) {
				ports.push({ port: row.externalPort, name: row.appName });
			}
		}
	}
	return ports;
};

/** A source's fields for a rule; no interface key at all when there is none. */
const withSource = (source: RuleFrom) =>
	source.interface
		? { from: source.from, interface: source.interface }
		: { from: source.from };

/**
 * Ports that were open and in use when the baseline first ran. They stay as
 * they were until you narrow them to the mesh or close them. Closing a host
 * port needs no rule, since incoming traffic is denied by default; a deny of
 * its own there could also shadow the SSH allow below it.
 */
export const keptRules = (
	kept: KeptPort[],
	context: Pick<
		CompileContext,
		| "meshSubnet"
		| "meshSubnets"
		| "sshPort"
		| "multiNetwork"
		| "networks"
		| "meshNetworks"
	>,
): CompiledRule[] =>
	kept.flatMap((entry): CompiledRule[] => {
		const base = {
			chain: entry.chain,
			protocol: entry.protocol,
			port: String(entry.port),
			origin: `kept:${entry.protocol}-${entry.port}`,
		};
		const label = `Kept open (${entry.process || "in use"})`;
		if (entry.scope === "any") {
			const ssh =
				entry.chain === "input" &&
				entry.protocol === "tcp" &&
				entry.port === context.sshPort;
			return [
				{
					...base,
					action: ssh ? "limit" : "allow",
					from: "any",
					comment: label,
				},
			];
		}
		const sources =
			entry.scope === "mesh" && meshSources(context).length > 0
				? meshSourceList(context as CompileContext)
				: [];
		if (sources.length > 0) {
			return sources.map((source) => ({
				...base,
				action: "allow" as const,
				...withSource(source),
				comment: `${label}, mesh only`,
			}));
		}
		// No usable source (also a network whose interface isn't known):
		// closed, as a port without a mesh always was.
		return entry.chain === "docker"
			? [{ ...base, action: "deny", from: "any", comment: "Closed" }]
			: [];
	});

/** The UDP port each mesh client listens on. */
const MESH_CLIENT_PORT: Record<MeshKind, string> = {
	netbird: "51820",
	tailscale: "41641",
	headscale: "41641",
};

/** Everything the rules are built from, loaded once. */
export type CompileState = {
	disabledAutoRules: string[];
	openDatabases: string[];
	keptPorts: KeptPort[];
	swarmActive: boolean;
	serverType: string | null;
	databases: { port: number; name: string }[];
	/** The mesh client kinds on the server; empty uses port 41641. */
	meshKinds: MeshKind[];
	userRules: {
		id: string;
		chain: RuleChain;
		action: RuleAction;
		protocol: RuleProtocol;
		port: string;
		comment: string;
		/** Already resolved; empty drops the rule. */
		from: RuleFrom[];
	}[];
};

/**
 * Turns what is deployed into rules, then adds the ones you wrote. No
 * database here, so the output for a given state can be tested directly.
 */
export const buildRules = (
	context: CompileContext,
	state: CompileState,
): CompiledRule[] => {
	const disabled = new Set(state.disabledAutoRules);
	const openDatabases = new Set(state.openDatabases);
	const mesh = meshSources(context);
	const scoped = interfaceScoped(context);
	// Whether there is a mesh is decided by its ranges, as before. With
	// interfaces in play a network whose interface isn't known drops out of
	// the list, and an empty list then matches nothing: it never turns into
	// "anywhere".
	const fromMesh: RuleFrom[] =
		mesh.length > 0 ? meshSourceList(context) : [{ from: "any" }];
	const rules: CompiledRule[] = [];
	const auto = (
		reason: string,
		rule: Omit<CompiledRule, "origin" | "comment" | "from"> & {
			comment?: string;
			source: RuleFrom;
		},
	) => {
		if (disabled.has(reason)) return;
		const { source, ...rest } = rule;
		rules.push({
			...rest,
			...withSource(source),
			comment: rule.comment ?? reason,
			origin: `auto:${reason}`,
		});
	};
	const anywhere: RuleFrom = { from: "any" };

	// SSH: from the mesh when there is one, otherwise rate-limited from
	// anywhere, so a server is never left unreachable.
	for (const source of fromMesh) {
		auto("ssh", {
			chain: "input",
			action: mesh.length > 0 ? "allow" : "limit",
			protocol: "tcp",
			port: String(context.sshPort),
			source,
			comment: mesh.length > 0 ? "SSH from the mesh" : "SSH (rate limited)",
		});
	}

	// Traefik runs on every deploy server, so HTTP and HTTPS stay open.
	if (state.serverType !== "build") {
		auto("web", {
			chain: "input",
			action: "allow",
			protocol: "tcp",
			port: "80",
			source: anywhere,
			comment: "HTTP",
		});
		auto("web-tls", {
			chain: "input",
			action: "allow",
			protocol: "tcp",
			port: "443",
			source: anywhere,
			comment: "HTTPS",
		});
	}

	// Swarm only ever talks to other servers, never to the internet.
	if (state.swarmActive) {
		for (const source of fromMesh) {
			for (const [protocol, ports] of [
				["tcp", ["2377", "7946"]],
				["udp", ["7946", "4789"]],
			] as const) {
				for (const port of ports) {
					auto("swarm", {
						chain: "input",
						action: "allow",
						protocol,
						port,
						source,
						comment: "Docker Swarm between servers",
					});
				}
			}
		}
	}

	// The monitoring agent answers only to Dokploy.
	const control = controlSourceList(context);
	// Without any known source the agent stays reachable, as it always was;
	// with interfaces in play an empty list means none of them is known.
	const monitoring = control.length > 0 || scoped ? control : [anywhere];
	for (const source of monitoring) {
		auto("monitoring", {
			chain: "input",
			action: "allow",
			protocol: "tcp",
			port: "4500",
			source,
			comment: "Metrics agent",
		});
	}

	if (mesh.length > 0) {
		const ports = [
			...new Set(
				state.meshKinds.length > 0
					? state.meshKinds.map((kind) => MESH_CLIENT_PORT[kind])
					: ["41641"],
			),
		];
		for (const port of ports) {
			auto("mesh", {
				chain: "input",
				action: "allow",
				protocol: "udp",
				port,
				source: anywhere,
				comment: "Mesh client",
			});
		}
	}

	// A database with a published port: reachable from the mesh only, unless
	// a rule you wrote says otherwise.
	for (const database of state.databases) {
		const open = openDatabases.has(database.name);
		if (!open && fromMesh.length === 0) {
			// Docker publishes the port past ufw, so without an allow it would
			// be open to everyone. Closed until its network's interface is known.
			auto(`database:${database.name}`, {
				chain: "docker",
				action: "deny",
				protocol: "tcp",
				port: String(database.port),
				source: anywhere,
				comment: `${database.name} (closed: no network interface known)`,
			});
			continue;
		}
		for (const source of open ? [anywhere] : fromMesh) {
			auto(`database:${database.name}`, {
				chain: "docker",
				action: "allow",
				protocol: "tcp",
				port: String(database.port),
				source,
				comment: open
					? `${database.name} (open to the internet on purpose)`
					: `${database.name} (published port)`,
			});
		}
	}

	const written: CompiledRule[] = state.userRules.flatMap((rule) =>
		rule.from.map((source) => ({
			chain: rule.chain,
			action: rule.action,
			protocol: rule.protocol,
			port: rule.port,
			...withSource(source),
			comment: rule.comment || "Custom rule",
			origin: `user:${rule.id}`,
		})),
	);

	// Both ufw and the managed chain stop at the first rule that matches, so
	// the rules you wrote go first, lowest priority number first. That is what
	// lets a deny of yours override an allow that was derived. Kept ports come
	// next, so a port that was in use before the baseline stays reachable.
	return [...written, ...keptRules(state.keptPorts, context), ...rules];
};

/**
 * Turns "what is deployed here" into rules, then adds the ones you wrote.
 * Auto rules carry a reason so the UI can explain them and you can switch
 * any of them off.
 */
export const compileRules = async (
	context: CompileContext,
): Promise<CompiledRule[]> => {
	const settings = await db.query.abhashServerFirewall.findFirst({
		where: eq(abhashServerFirewall.serverId, context.serverId),
	});
	const baseline = await db.query.abhashServerBaseline.findFirst({
		where: eq(abhashServerBaseline.target, context.serverId),
		columns: { keptPorts: true, openDatabases: true },
	});
	const meta = await db.query.abhashServerMeta.findFirst({
		where: eq(abhashServerMeta.serverId, context.serverId),
	});
	const row = await db.query.server.findFirst({
		where: eq(server.serverId, context.serverId),
		columns: { serverType: true },
	});
	let meshKinds = context.meshKinds ?? [];
	if (!context.meshKinds && meshSources(context).length > 0) {
		const provider = await activeProvider(context.organizationId);
		meshKinds = provider ? [provider.kind] : [];
	}

	const userRows = await db.query.abhashFirewallRule.findMany({
		where: and(
			eq(abhashFirewallRule.organizationId, context.organizationId),
			eq(abhashFirewallRule.enabled, true),
		),
		orderBy: [abhashFirewallRule.priority, abhashFirewallRule.createdAt],
	});
	const policyIds = settings?.policyIds ?? [];
	const userRules: CompileState["userRules"] = [];
	for (const rule of userRows) {
		const applies =
			rule.serverId === context.serverId ||
			(rule.policyId && policyIds.includes(rule.policyId));
		if (!applies) continue;
		userRules.push({
			id: rule.id,
			chain: rule.chain,
			action: rule.action,
			protocol: rule.protocol,
			port: rule.port,
			comment: rule.comment,
			from: await resolveSource(rule.source, context),
		});
	}

	return buildRules(context, {
		disabledAutoRules: settings?.disabledAutoRules ?? [],
		openDatabases: baseline?.openDatabases ?? [],
		keptPorts: baseline?.keptPorts ?? [],
		swarmActive: meta?.facts?.swarm === "active",
		serverType: row?.serverType ?? null,
		databases: await databasePorts(context.serverId),
		meshKinds,
		userRules,
	});
};

/** Exported for tests: how a stored source resolves in a context. */
export const resolveRuleSource = resolveSource;

/**
 * The mesh range a server is on, used for "from the mesh" rules: its
 * preferred network's range. A tailnet hands out addresses from the whole
 * CGNAT range, so that is its range; another mesh uses the range it
 * reports, or the server's own /16.
 */
export const meshSubnetFor = async (serverId: string) =>
	(await serverNetworks(serverId))[0]?.range ?? null;

/**
 * Where Dokploy's connections come from on each path it may use. On a
 * network that is Dokploy's own peer address there, or the network's range
 * while that isn't known. On the public address it is Dokploy's public IP.
 */
export const pathOrigins = (input: {
	candidates: PathCandidate[];
	networks: {
		providerId: string;
		name: string;
		range: string;
		controlIp: string | null;
		/** The interface its traffic arrives on, when known. */
		interface?: string | null;
	}[];
	serverIp: string | null;
	multiNetwork: boolean;
	meshSubnet: string | null;
}): ControlOrigin[] =>
	input.candidates.map((candidate) => {
		const network =
			input.networks.find(
				(entry) => entry.providerId === candidate.providerId,
			) ??
			input.networks.find((entry) =>
				cidrContains(entry.range, candidate.address),
			);
		if (network) {
			return {
				label: network.name,
				address: network.controlIp ?? network.range,
				...(network.interface !== undefined
					? { interface: network.interface }
					: {}),
			};
		}
		if (cidrContains(CGNAT_RANGE, candidate.address)) {
			return { label: "the mesh", address: input.meshSubnet ?? CGNAT_RANGE };
		}
		const publicIp =
			input.serverIp && isIP(input.serverIp) === 4 ? input.serverIp : null;
		return {
			label: "the public address",
			// One network: without Dokploy's public IP the mesh range stands in,
			// as it always did. With several, an unknown source needs "anywhere".
			address: publicIp ?? (input.multiNetwork ? null : input.meshSubnet),
		};
	});

const sshCheck = (
	rules: CompiledRule[],
	sshPort: number,
	origin: string | null,
	/**
	 * With several paths, a range stands for an address Dokploy may have
	 * anywhere in it, so a deny over any part of the range counts.
	 */
	strict = false,
	/** The interface Dokploy's traffic arrives on over this path, if known. */
	via: string | null = null,
) => {
	// A rule for one interface only matches traffic that is known to arrive
	// there. A deny is the other way round: unless Dokploy's interface is
	// known to be another one, it may catch Dokploy.
	const allowsVia = (rule: CompiledRule) =>
		!rule.interface || (!!via && rule.interface === via);
	const deniesVia = (rule: CompiledRule) =>
		!rule.interface || !via || rule.interface === via;
	const blocks = (rule: CompiledRule) =>
		rule.action === "deny" || rule.action === "reject";
	const onInterface = (rule: CompiledRule) =>
		blocks(rule) ? deniesVia(rule) : allowsVia(rule);
	const covers = (rule: CompiledRule) =>
		onInterface(rule) &&
		(rule.from === "any" || (!!origin && cidrContains(rule.from, origin)));
	const port = String(sshPort);
	const onSsh = (rule: CompiledRule) => {
		const [start, end] = rule.port.split(":");
		return (
			rule.chain === "input" &&
			rule.protocol === "tcp" &&
			Number(start) <= Number(port) &&
			Number(end ?? start) >= Number(port)
		);
	};
	// First match wins on the server, so it has to win here too: an allow
	// further down does not help once a deny above it has caught Dokploy.
	const isRange = !!origin && origin.includes("/") && !origin.endsWith("/32");
	const catches = (rule: CompiledRule) =>
		covers(rule) ||
		(strict &&
			isRange &&
			rule.from !== "any" &&
			blocks(rule) &&
			deniesVia(rule) &&
			cidrOverlaps(rule.from, origin as string));
	const first = rules.find((rule) => onSsh(rule) && catches(rule));
	if (!first) {
		return rules.some(onSsh)
			? "No SSH rule covers the address Dokploy connects from"
			: "No rule allows SSH; that would lock Dokploy out";
	}
	return blocks(first)
		? "A rule blocks SSH from the address Dokploy connects from before any rule allows it"
		: null;
};

/**
 * Nothing may be applied that would cut a connection Dokploy uses,
 * including the failover paths it may need when the preferred one is down.
 */
export const wouldLockOut = (
	rules: CompiledRule[],
	context: CompileContext,
) => {
	if (context.origins?.length) {
		for (const origin of context.origins) {
			const problem = sshCheck(
				rules,
				context.sshPort,
				origin.address,
				context.origins.length > 1,
				origin.interface ?? null,
			);
			if (problem) {
				return context.origins.length > 1
					? `${problem} over ${origin.label}`
					: problem;
			}
		}
		return null;
	}
	// Without a known address, the mesh range stands in for where Dokploy is.
	return sshCheck(
		rules,
		context.sshPort,
		context.controlAddress ?? context.meshSubnet ?? null,
	);
};
