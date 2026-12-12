import { z } from "zod";

/**
 * NetBird keeps no policy file, so Dokploy writes one: `network.json` holds
 * the groups, policies, routes, nameserver groups and device checks by name,
 * and applying it turns the difference into API calls in dependency order.
 */

export type NbRef = { id: string; name: string };

export type NbPeer = {
	id: string;
	name: string;
	ip: string;
	dns_label?: string;
	connected: boolean;
	last_seen?: string;
	version?: string;
	os?: string;
	approval_required?: boolean;
	ssh_enabled?: boolean;
	login_expiration_enabled?: boolean;
	inactivity_expiration_enabled?: boolean;
	login_expired?: boolean;
	groups?: NbRef[];
	user_id?: string;
};

export type NbGroup = {
	id: string;
	name: string;
	peers_count?: number;
	peers?: NbRef[];
	issued?: string;
};

export type NbRule = {
	id?: string;
	name: string;
	description?: string;
	enabled: boolean;
	action: string;
	bidirectional: boolean;
	protocol: string;
	ports?: string[];
	port_ranges?: { start: number; end: number }[];
	sources?: (NbRef | string)[] | null;
	destinations?: (NbRef | string)[] | null;
};

export type NbPolicy = {
	id: string;
	name: string;
	description?: string;
	enabled: boolean;
	source_posture_checks?: string[];
	rules: NbRule[];
};

export type NbRoute = {
	id: string;
	network_id: string;
	description?: string;
	enabled: boolean;
	network?: string;
	domains?: string[];
	peer?: string;
	peer_groups?: string[];
	groups: string[];
	access_control_groups?: string[];
	metric: number;
	masquerade: boolean;
	keep_route?: boolean;
	skip_auto_apply?: boolean;
};

export type NbNameserverGroup = {
	id: string;
	name: string;
	description?: string;
	nameservers: { ip: string; ns_type: string; port: number }[];
	enabled: boolean;
	groups: string[];
	primary: boolean;
	domains: string[];
	search_domains_enabled: boolean;
};

export type NbPosture = {
	id: string;
	name: string;
	description?: string;
	checks: Record<string, unknown>;
};

export type NbState = {
	peers: NbPeer[];
	groups: NbGroup[];
	policies: NbPolicy[];
	routes: NbRoute[];
	nameservers: NbNameserverGroup[];
	postures: NbPosture[];
};

const name = z.string().trim().min(1).max(200);

export const networkJsonSchema = z
	.object({
		groups: z
			.array(z.object({ name, peers: z.array(name).default([]) }).strict())
			.default([]),
		postureChecks: z
			.array(
				z
					.object({
						name,
						description: z.string().optional(),
						checks: z.record(z.string(), z.unknown()),
					})
					.strict(),
			)
			.default([]),
		policies: z
			.array(
				z
					.object({
						name,
						description: z.string().optional(),
						enabled: z.boolean().default(true),
						postureChecks: z.array(name).optional(),
						rules: z
							.array(
								z
									.object({
										name,
										description: z.string().optional(),
										enabled: z.boolean().default(true),
										action: z.enum(["accept", "drop"]).default("accept"),
										bidirectional: z.boolean().default(false),
										protocol: z.enum([
											"all",
											"tcp",
											"udp",
											"icmp",
											"netbird-ssh",
										]),
										ports: z.array(z.string()).optional(),
										portRanges: z
											.array(
												z.object({
													start: z.number().int(),
													end: z.number().int(),
												}),
											)
											.optional(),
										sources: z.array(name),
										destinations: z.array(name),
									})
									.strict(),
							)
							.min(1),
					})
					.strict(),
			)
			.default([]),
		routes: z
			.array(
				z
					.object({
						networkId: name,
						description: z.string().optional(),
						network: z.string().optional(),
						domains: z.array(z.string()).optional(),
						enabled: z.boolean().default(true),
						peer: z.string().optional(),
						peerGroups: z.array(name).optional(),
						groups: z.array(name).min(1),
						accessControlGroups: z.array(name).optional(),
						metric: z.number().int().min(1).max(9999).default(9999),
						masquerade: z.boolean().default(true),
						keepRoute: z.boolean().optional(),
					})
					.strict(),
			)
			.default([]),
		nameservers: z
			.array(
				z
					.object({
						name,
						description: z.string().optional(),
						nameservers: z
							.array(
								z
									.object({
										ip: z.string(),
										type: z.literal("udp").default("udp"),
										port: z.number().int().default(53),
									})
									.strict(),
							)
							.min(1),
						groups: z.array(name).min(1),
						domains: z.array(z.string()).default([]),
						primary: z.boolean().default(false),
						enabled: z.boolean().default(true),
						searchDomainsEnabled: z.boolean().default(false),
					})
					.strict(),
			)
			.default([]),
	})
	.strict();

export type NetworkJson = z.infer<typeof networkJsonSchema>;

/** Groups NetBird fills itself: "All" and ones synced from an IdP. */
export const isSystemGroup = (group: NbGroup) =>
	group.name === "All" || (!!group.issued && group.issued !== "api");

const refName = (ref: NbRef | string, groups: NbGroup[]) =>
	typeof ref === "string"
		? (groups.find((group) => group.id === ref)?.name ?? ref)
		: ref.name;

/** Peer names when they are unique, ids when two peers share a name. */
const peerLabel = (peers: NbPeer[]) => {
	const counts = new Map<string, number>();
	for (const peer of peers)
		counts.set(peer.name, (counts.get(peer.name) ?? 0) + 1);
	return (id: string) => {
		const peer = peers.find((row) => row.id === id);
		if (!peer) return id;
		return (counts.get(peer.name) ?? 0) > 1 ? peer.id : peer.name;
	};
};

const sortByName = <T extends { name: string }>(rows: T[]) =>
	[...rows].sort((a, b) => a.name.localeCompare(b.name));

export const buildNetworkJson = (state: NbState): NetworkJson => {
	const label = peerLabel(state.peers);
	const groupName = (id: string) => refName(id, state.groups);
	const postureName = (id: string) =>
		state.postures.find((posture) => posture.id === id)?.name ?? id;
	return {
		groups: sortByName(
			state.groups
				.filter((group) => !isSystemGroup(group))
				.map((group) => ({
					name: group.name,
					peers: (group.peers ?? []).map((peer) => label(peer.id)).sort(),
				})),
		),
		postureChecks: sortByName(
			state.postures.map((posture) => ({
				name: posture.name,
				...(posture.description ? { description: posture.description } : {}),
				checks: posture.checks,
			})),
		),
		policies: sortByName(
			state.policies.map((policy) => ({
				name: policy.name,
				...(policy.description ? { description: policy.description } : {}),
				enabled: policy.enabled,
				...(policy.source_posture_checks?.length
					? { postureChecks: policy.source_posture_checks.map(postureName) }
					: {}),
				rules: policy.rules.map((rule) => ({
					name: rule.name,
					...(rule.description ? { description: rule.description } : {}),
					enabled: rule.enabled,
					action: rule.action === "drop" ? "drop" : "accept",
					bidirectional: rule.bidirectional,
					protocol:
						rule.protocol as NetworkJson["policies"][number]["rules"][number]["protocol"],
					...(rule.ports?.length ? { ports: rule.ports } : {}),
					...(rule.port_ranges?.length ? { portRanges: rule.port_ranges } : {}),
					sources: (rule.sources ?? []).map((ref) =>
						refName(ref, state.groups),
					),
					destinations: (rule.destinations ?? []).map((ref) =>
						refName(ref, state.groups),
					),
				})),
			})),
		),
		routes: [...state.routes]
			.sort((a, b) => a.network_id.localeCompare(b.network_id))
			.map((route) => ({
				networkId: route.network_id,
				...(route.description ? { description: route.description } : {}),
				...(route.network ? { network: route.network } : {}),
				...(route.domains?.length ? { domains: route.domains } : {}),
				enabled: route.enabled,
				...(route.peer ? { peer: label(route.peer) } : {}),
				...(route.peer_groups?.length
					? { peerGroups: route.peer_groups.map(groupName) }
					: {}),
				groups: route.groups.map(groupName),
				...(route.access_control_groups?.length
					? { accessControlGroups: route.access_control_groups.map(groupName) }
					: {}),
				metric: route.metric,
				masquerade: route.masquerade,
				...(route.keep_route !== undefined
					? { keepRoute: route.keep_route }
					: {}),
			})),
		nameservers: sortByName(
			state.nameservers.map((group) => ({
				name: group.name,
				...(group.description ? { description: group.description } : {}),
				nameservers: group.nameservers.map((server) => ({
					ip: server.ip,
					type: "udp" as const,
					port: server.port,
				})),
				groups: group.groups.map(groupName),
				domains: group.domains,
				primary: group.primary,
				enabled: group.enabled,
				searchDomainsEnabled: group.search_domains_enabled,
			})),
		),
	};
};

export const renderNetworkJson = (doc: NetworkJson) =>
	`${JSON.stringify(doc, null, 2)}\n`;

const routeKey = (route: {
	networkId: string;
	peer?: string;
	peerGroups?: string[];
}) => `${route.networkId}@${route.peer ?? (route.peerGroups ?? []).join("+")}`;

/** Parses and checks a network.json against the network it will apply to. */
export const readNetworkJson = (content: string, state: NbState) => {
	const problems: string[] = [];
	let raw: unknown;
	try {
		raw = JSON.parse(content);
	} catch (error) {
		return {
			doc: null,
			problems: [
				`Not valid JSON: ${error instanceof Error ? error.message : error}`,
			],
		};
	}
	const parsed = networkJsonSchema.safeParse(raw);
	if (!parsed.success) {
		return {
			doc: null,
			problems: parsed.error.issues.map(
				(issue) =>
					`${issue.path.join(".") || "network.json"}: ${issue.message}`,
			),
		};
	}
	const doc = parsed.data;
	const groupNames = new Set([
		...doc.groups.map((group) => group.name),
		...state.groups.filter(isSystemGroup).map((group) => group.name),
	]);
	const postureNames = new Set(doc.postureChecks.map((check) => check.name));
	const peerIds = new Set(state.peers.map((peer) => peer.id));
	const peerNames = new Set(state.peers.map((peer) => peer.name));
	const dupes = (label: string, names: string[]) => {
		const seen = new Set<string>();
		for (const entry of names) {
			if (seen.has(entry)) problems.push(`${label} "${entry}" appears twice`);
			seen.add(entry);
		}
	};
	dupes(
		"Group",
		doc.groups.map((group) => group.name),
	);
	dupes(
		"Policy",
		doc.policies.map((policy) => policy.name),
	);
	dupes(
		"Nameserver group",
		doc.nameservers.map((group) => group.name),
	);
	dupes(
		"Device check",
		doc.postureChecks.map((check) => check.name),
	);
	dupes("Route", doc.routes.map(routeKey));
	const needGroup = (where: string, list: string[] = []) => {
		for (const entry of list) {
			if (!groupNames.has(entry))
				problems.push(`${where} uses group "${entry}", which isn't defined`);
		}
	};
	const needPeer = (where: string, entry?: string) => {
		if (entry && !peerIds.has(entry) && !peerNames.has(entry))
			problems.push(
				`${where} names device "${entry}", which isn't in the network`,
			);
	};
	for (const group of doc.groups) {
		for (const peer of group.peers) needPeer(`Group "${group.name}"`, peer);
	}
	for (const policy of doc.policies) {
		for (const rule of policy.rules) {
			needGroup(`Policy "${policy.name}"`, [
				...rule.sources,
				...rule.destinations,
			]);
		}
		for (const check of policy.postureChecks ?? []) {
			if (!postureNames.has(check))
				problems.push(
					`Policy "${policy.name}" uses device check "${check}", which isn't defined`,
				);
		}
	}
	for (const route of doc.routes) {
		const where = `Route "${route.networkId}"`;
		if (!route.network && !route.domains?.length)
			problems.push(`${where} needs a network or domains`);
		if (!route.peer && !route.peerGroups?.length)
			problems.push(`${where} needs a peer or peer groups`);
		needPeer(where, route.peer);
		needGroup(where, [
			...(route.peerGroups ?? []),
			...route.groups,
			...(route.accessControlGroups ?? []),
		]);
	}
	for (const group of doc.nameservers) {
		needGroup(`Nameserver group "${group.name}"`, group.groups);
		if (!group.primary && group.domains.length === 0)
			problems.push(
				`Nameserver group "${group.name}" needs domains or primary: true`,
			);
	}
	return { doc: problems.length ? null : doc, problems };
};

const canonical = (value: unknown): string =>
	JSON.stringify(value, (_key, entry) =>
		entry && typeof entry === "object" && !Array.isArray(entry)
			? Object.fromEntries(
					Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)),
				)
			: entry,
	);

const sshCovered = (
	rule: NetworkJson["policies"][number]["rules"][number],
	port: number,
) =>
	rule.protocol === "all" ||
	(rule.protocol === "tcp" &&
		(!rule.ports?.length || rule.ports.includes(String(port))));

/**
 * Problems with an edit of network.json: changes to Dokploy's own groups and
 * policies, and anything that cuts Dokploy's SSH path to the servers.
 */
export const checkNetworkEdit = (
	prefix: string,
	sshPort: number,
	before: NetworkJson,
	after: NetworkJson,
) => {
	const problems: string[] = [];
	const owned = (entry: { name: string }) =>
		entry.name.startsWith(`${prefix}-`);
	for (const key of ["groups", "policies"] as const) {
		const was = new Map<string, string>(
			(before[key] as { name: string }[])
				.filter(owned)
				.map((entry) => [entry.name, canonical(entry)]),
		);
		const now = new Map<string, string>(
			(after[key] as { name: string }[])
				.filter(owned)
				.map((entry) => [entry.name, canonical(entry)]),
		);
		const label = key === "groups" ? "Group" : "Policy";
		for (const [entry, value] of was) {
			if (!now.has(entry))
				problems.push(
					`${label} "${entry}" is managed by Dokploy and can't be removed here`,
				);
			else if (now.get(entry) !== value)
				problems.push(
					`${label} "${entry}" is managed by Dokploy; change it in the secure network settings instead`,
				);
		}
		for (const entry of now.keys()) {
			if (!was.has(entry))
				problems.push(
					`${label} "${entry}" uses Dokploy's prefix "${prefix}-"; pick another name`,
				);
		}
	}
	const control = `${prefix}-control`;
	const servers = `${prefix}-servers`;
	const reaches = (doc: NetworkJson) =>
		doc.policies.some(
			(policy) =>
				policy.enabled &&
				policy.name === `${prefix}-control-to-servers` &&
				policy.rules.some(
					(rule) =>
						rule.enabled &&
						rule.action === "accept" &&
						rule.sources.includes(control) &&
						rule.destinations.includes(servers) &&
						sshCovered(rule, sshPort),
				),
		);
	if (reaches(before)) {
		if (!reaches(after)) {
			problems.push(
				`This turns off "${prefix}-control-to-servers", the policy Dokploy uses to reach your servers over SSH`,
			);
		}
		for (const policy of after.policies) {
			if (!policy.enabled) continue;
			for (const rule of policy.rules) {
				if (
					rule.enabled &&
					rule.action === "drop" &&
					rule.destinations.includes(servers) &&
					(rule.sources.includes(control) || rule.sources.includes("All")) &&
					sshCovered(rule, sshPort)
				) {
					problems.push(
						`Rule "${rule.name}" in policy "${policy.name}" drops SSH from Dokploy to your servers`,
					);
				}
			}
		}
	}
	return [...new Set(problems)];
};

export type NbCall = {
	method: "POST" | "PUT" | "DELETE";
	path: string;
	body?: unknown;
	/** One line for the "what will change" list. */
	label: string;
	/** Fills ids of objects created earlier in the same apply. */
	resolve?: (ids: Map<string, string>) => unknown;
};

/**
 * The API calls that turn the current network into `doc`. Objects are matched
 * by name (routes by network id and peer); creates and updates go first, in
 * the order objects reference each other, then deletes in reverse.
 */
export const planNetworkApply = (state: NbState, doc: NetworkJson) => {
	const calls: NbCall[] = [];
	const peerId = (entry: string) =>
		state.peers.find((peer) => peer.id === entry)?.id ??
		state.peers.find((peer) => peer.name === entry)?.id ??
		entry;
	const groupKey = (entry: string) => `group:${entry}`;
	const postureKey = (entry: string) => `posture:${entry}`;
	const known = new Map<string, string>();
	for (const group of state.groups) known.set(groupKey(group.name), group.id);
	for (const posture of state.postures)
		known.set(postureKey(posture.name), posture.id);
	const groupIds = (ids: Map<string, string>, list: string[] = []) =>
		list.map((entry) => ids.get(groupKey(entry)) ?? entry);
	const before = buildNetworkJson(state);
	const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

	for (const check of doc.postureChecks) {
		const current = state.postures.find((row) => row.name === check.name);
		const body = {
			name: check.name,
			description: check.description ?? "",
			checks: check.checks,
		};
		if (!current) {
			calls.push({
				method: "POST",
				path: "/posture-checks",
				body,
				label: `create device check ${check.name}`,
			});
		} else if (
			!same(
				before.postureChecks.find((row) => row.name === check.name),
				check,
			)
		) {
			calls.push({
				method: "PUT",
				path: `/posture-checks/${current.id}`,
				body,
				label: `update device check ${check.name}`,
			});
		}
	}

	for (const group of doc.groups) {
		const current = state.groups.find((row) => row.name === group.name);
		const body = { name: group.name, peers: group.peers.map(peerId) };
		if (!current) {
			calls.push({
				method: "POST",
				path: "/groups",
				body,
				label: `create group ${group.name}`,
			});
		} else if (
			!isSystemGroup(current) &&
			!same(
				before.groups.find((row) => row.name === group.name),
				group,
			)
		) {
			calls.push({
				method: "PUT",
				path: `/groups/${current.id}`,
				body,
				label: `update group ${group.name}`,
			});
		}
	}

	for (const policy of doc.policies) {
		const current = state.policies.find((row) => row.name === policy.name);
		if (
			current &&
			same(
				before.policies.find((row) => row.name === policy.name),
				policy,
			)
		)
			continue;
		calls.push({
			method: current ? "PUT" : "POST",
			path: current ? `/policies/${current.id}` : "/policies",
			label: `${current ? "update" : "create"} policy ${policy.name}`,
			resolve: (ids) => ({
				name: policy.name,
				description: policy.description ?? "",
				enabled: policy.enabled,
				source_posture_checks: (policy.postureChecks ?? []).map(
					(entry) => ids.get(postureKey(entry)) ?? entry,
				),
				rules: policy.rules.map((rule, index) => ({
					...(current?.rules[index]?.id
						? { id: current.rules[index]?.id }
						: {}),
					name: rule.name,
					description: rule.description ?? "",
					enabled: rule.enabled,
					action: rule.action,
					bidirectional: rule.bidirectional,
					protocol: rule.protocol,
					...(rule.ports?.length ? { ports: rule.ports } : {}),
					...(rule.portRanges?.length ? { port_ranges: rule.portRanges } : {}),
					sources: groupIds(ids, rule.sources),
					destinations: groupIds(ids, rule.destinations),
				})),
			}),
		});
	}

	const currentRoutes = new Map(
		before.routes.map((route, index) => [
			routeKey(route),
			{ doc: route, row: state.routes[index] as NbRoute },
		]),
	);
	for (const route of doc.routes) {
		const current = currentRoutes.get(routeKey(route));
		if (current && same(current.doc, route)) continue;
		calls.push({
			method: current ? "PUT" : "POST",
			path: current ? `/routes/${current.row.id}` : "/routes",
			label: `${current ? "update" : "create"} route ${route.networkId}`,
			resolve: (ids) => ({
				network_id: route.networkId,
				description: route.description ?? "",
				enabled: route.enabled,
				...(route.network ? { network: route.network } : {}),
				...(route.domains?.length ? { domains: route.domains } : {}),
				...(route.peer ? { peer: peerId(route.peer) } : {}),
				...(route.peerGroups?.length
					? { peer_groups: groupIds(ids, route.peerGroups) }
					: {}),
				groups: groupIds(ids, route.groups),
				...(route.accessControlGroups?.length
					? { access_control_groups: groupIds(ids, route.accessControlGroups) }
					: {}),
				metric: route.metric,
				masquerade: route.masquerade,
				keep_route: route.keepRoute ?? false,
				skip_auto_apply: current?.row.skip_auto_apply ?? false,
			}),
		});
	}

	for (const group of doc.nameservers) {
		const current = state.nameservers.find((row) => row.name === group.name);
		if (
			current &&
			same(
				before.nameservers.find((row) => row.name === group.name),
				group,
			)
		)
			continue;
		calls.push({
			method: current ? "PUT" : "POST",
			path: current ? `/dns/nameservers/${current.id}` : "/dns/nameservers",
			label: `${current ? "update" : "create"} nameserver group ${group.name}`,
			resolve: (ids) => ({
				name: group.name,
				description: group.description ?? "",
				nameservers: group.nameservers.map((server) => ({
					ip: server.ip,
					ns_type: server.type,
					port: server.port,
				})),
				groups: groupIds(ids, group.groups),
				domains: group.domains,
				primary: group.primary,
				enabled: group.enabled,
				search_domains_enabled: group.searchDomainsEnabled,
			}),
		});
	}

	for (const policy of state.policies) {
		if (!doc.policies.some((row) => row.name === policy.name))
			calls.push({
				method: "DELETE",
				path: `/policies/${policy.id}`,
				label: `delete policy ${policy.name}`,
			});
	}
	const wantedRoutes = new Set(doc.routes.map(routeKey));
	for (const [key, current] of currentRoutes) {
		if (!wantedRoutes.has(key))
			calls.push({
				method: "DELETE",
				path: `/routes/${current.row.id}`,
				label: `delete route ${current.doc.networkId}`,
			});
	}
	for (const group of state.nameservers) {
		if (!doc.nameservers.some((row) => row.name === group.name))
			calls.push({
				method: "DELETE",
				path: `/dns/nameservers/${group.id}`,
				label: `delete nameserver group ${group.name}`,
			});
	}
	for (const group of state.groups) {
		if (isSystemGroup(group)) continue;
		if (!doc.groups.some((row) => row.name === group.name))
			calls.push({
				method: "DELETE",
				path: `/groups/${group.id}`,
				label: `delete group ${group.name}`,
			});
	}
	for (const posture of state.postures) {
		if (!doc.postureChecks.some((row) => row.name === posture.name))
			calls.push({
				method: "DELETE",
				path: `/posture-checks/${posture.id}`,
				label: `delete device check ${posture.name}`,
			});
	}
	return { calls, known };
};
