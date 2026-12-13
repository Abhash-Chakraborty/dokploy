import { DEFAULT_MESH_INTERFACE, isInterfaceName } from "./interfaces";
import {
	buildNetworkJson,
	isSystemGroup,
	type NbGroup,
	type NbNameserverGroup,
	type NbPeer,
	type NbPolicy,
	type NbPosture,
	type NbRef,
	type NbRoute,
	type NbState,
	planNetworkApply,
	readNetworkJson,
	renderNetworkJson,
} from "./netbird-network";
import { contentHash } from "./policy-guard";
import {
	type EnrollmentKey,
	MeshApiError,
	type MeshDevice,
	type MeshKey,
	type MeshPeer,
	type MeshProvider,
	type MeshProxy,
	type MeshRoute,
	offered,
	type PolicyPlan,
	type ProviderContext,
	request,
} from "./types";

type NbSetupKey = {
	id: string;
	name: string;
	type: string;
	valid: boolean;
	revoked: boolean;
	expires?: string;
	used_times?: number;
	auto_groups?: string[];
	ephemeral?: boolean;
	updated_at?: string;
};

type NbNetwork = {
	id: string;
	name: string;
	description?: string;
	routers?: string[];
	resources?: string[];
};

/** A reverse proxy service, as `GET /api/reverse-proxies/services` returns it (NetBird 0.65+). */
type NbProxyService = {
	id: string;
	name?: string;
	domain: string;
	mode?: string;
	enabled: boolean;
	private?: boolean;
	targets?: {
		target_id?: string;
		target_type?: string;
		host?: string;
		port: number;
		protocol?: string;
		path?: string;
		enabled?: boolean;
	}[];
	auth?: Record<string, { enabled?: boolean } | { enabled?: boolean }[] | null>;
	meta?: { status?: string };
};

const authEnabled = (auth: NbProxyService["auth"]) =>
	Object.values(auth ?? {}).some((entry) =>
		Array.isArray(entry)
			? entry.some((item) => item?.enabled)
			: Boolean(entry?.enabled),
	);

/** NetBird takes setup key lifetimes between one day and one year. */
const MIN_KEY_SECONDS = 86_400;
const MAX_KEY_SECONDS = 31_536_000;

const peerBody = (peer: NbPeer, change: Partial<NbPeer>) => ({
	name: peer.name,
	ssh_enabled: !!peer.ssh_enabled,
	login_expiration_enabled: !!peer.login_expiration_enabled,
	inactivity_expiration_enabled: !!peer.inactivity_expiration_enabled,
	...change,
});

const portsOf = (rule: NbPolicy["rules"][number]) => [
	...(rule.ports ?? []).map((port) => `${rule.protocol}:${port}`),
	...(rule.port_ranges ?? []).map(
		(range) => `${rule.protocol}:${range.start}-${range.end}`,
	),
];

const refId = (ref: NbRef | string) => (typeof ref === "string" ? ref : ref.id);

const SWARM_PORTS = {
	tcp: [2377, 7946],
	udp: [7946, 4789],
};

/**
 * NetBird, self-hosted. Dokploy only ever creates or updates objects whose
 * name starts with the configured prefix (`dokploy-` by default), so an
 * existing NetBird install keeps its own groups, policies and peers.
 */
export const netbird = (context: ProviderContext): MeshProvider => {
	const api = <T>(path: string, init: RequestInit = {}) =>
		request<T>(context, `/api${path}`, { ...init, auth: "token" });
	const prefix = context.settings.groupPrefix || "dokploy";
	const groupNames = {
		control: `${prefix}-control`,
		servers: `${prefix}-servers`,
	};
	const policyNames = {
		controlToServers: `${prefix}-control-to-servers`,
		swarm: `${prefix}-swarm`,
	};

	const groups = () => api<NbGroup[]>("/groups");
	const peers = () => api<NbPeer[]>("/peers");
	const peer = (id: string) => api<NbPeer>(`/peers/${id}`);
	const updatePeer = async (id: string, change: Partial<NbPeer>) => {
		await api(`/peers/${id}`, {
			method: "PUT",
			body: JSON.stringify(peerBody(await peer(id), change)),
		});
	};
	const optional = <T>(path: string, fallback: T) =>
		offered(path, () => api<T>(path)).catch((error) => {
			if (error instanceof Error && error.name === "MeshNotOffered")
				return fallback;
			throw error;
		});

	const state = async (): Promise<NbState> => {
		const [peerRows, groupRows, policies, routes, nameservers, postures] =
			await Promise.all([
				peers(),
				groups(),
				api<NbPolicy[]>("/policies"),
				optional<NbRoute[]>("/routes", []),
				optional<NbNameserverGroup[]>("/dns/nameservers", []),
				optional<NbPosture[]>("/posture-checks", []),
			]);
		return {
			peers: peerRows,
			groups: groupRows,
			policies,
			routes,
			nameservers,
			postures,
		};
	};

	const readDocument = async () => {
		const current = await state();
		const content = renderNetworkJson(buildNetworkJson(current));
		return { current, content, version: contentHash(content) };
	};

	const ensureGroup = async (name: string, dryRun: boolean) => {
		const existing = (await groups()).find((group) => group.name === name);
		if (existing) return { group: existing, created: false };
		if (dryRun) return { group: null, created: true };
		const created = await api<NbGroup>("/groups", {
			method: "POST",
			body: JSON.stringify({ name, peers: [] }),
		});
		return { group: created, created: true };
	};

	const sameRules = (found: NbPolicy, rules: ReturnType<typeof rule>[]) =>
		(found.rules ?? []).length === rules.length &&
		rules.every((want, index) => {
			const have = found.rules?.[index];
			if (!have) return false;
			const ids = (list?: (NbRef | string)[] | null) =>
				(list ?? []).map(refId).sort().join(",");
			return (
				have.protocol === want.protocol &&
				[...(have.ports ?? [])].sort().join(",") ===
					[...want.ports].sort().join(",") &&
				ids(have.sources) === [...want.sources].sort().join(",") &&
				ids(have.destinations) === [...want.destinations].sort().join(",")
			);
		});

	const rule = (
		name: string,
		sources: string[],
		destinations: string[],
		protocol: "tcp" | "udp",
		ports: number[],
	) => ({
		name,
		description: "Managed by Dokploy",
		enabled: true,
		action: "accept",
		bidirectional: false,
		protocol,
		ports: ports.map(String),
		sources,
		destinations,
	});

	return {
		kind: "netbird",

		async test() {
			const rows = await peers();
			return {
				ok: true,
				detail: `Reachable, ${rows.length} peer${rows.length === 1 ? "" : "s"} in the network`,
			};
		},

		async listPeers(): Promise<MeshPeer[]> {
			const rows = await peers();
			return rows.map((peer) => ({
				id: peer.id,
				name: peer.name,
				ip: peer.ip,
				hostname: peer.dns_label,
				connected: !!peer.connected,
				lastSeen: peer.last_seen,
				version: peer.version,
				os: peer.os,
			}));
		},

		/** The account's network range (Settings > Networks in NetBird). */
		async networkRange() {
			const accounts =
				await api<{ settings?: { network_range?: unknown } }[]>("/accounts");
			const range = accounts?.[0]?.settings?.network_range;
			return typeof range === "string" ? range : null;
		},

		async createEnrollmentKey(name: string): Promise<EnrollmentKey> {
			const servers = await ensureGroup(groupNames.servers, false);
			const created = await api<{ key: string; expires: string }>(
				"/setup-keys",
				{
					method: "POST",
					body: JSON.stringify({
						name: `${prefix}-${name}`,
						type: "one-off",
						// The shortest NetBird allows; a one-off key is spent by the
						// enrollment anyway.
						expires_in: MIN_KEY_SECONDS,
						usage_limit: 1,
						ephemeral: false,
						auto_groups: servers.group ? [servers.group.id] : [],
					}),
				},
			);
			if (!created?.key)
				throw new MeshApiError("NetBird returned no setup key");
			return { key: created.key, expiresAt: created.expires };
		},

		joinCommand(key: string, hostname: string) {
			const dns = context.settings.manageDns ? "" : " --disable-dns";
			const rosenpass = context.settings.rosenpass
				? " --enable-rosenpass --rosenpass-permissive"
				: "";
			// NetBird CLI: `netbird up --interface-name` (default "wt0"). Only
			// passed when another name is set, so the firewall's rules for this
			// network match the interface the client really creates.
			const configured = context.settings.interfaceName;
			const iface =
				configured &&
				isInterfaceName(configured) &&
				configured !== DEFAULT_MESH_INTERFACE.netbird
					? ` --interface-name '${configured}'`
					: "";
			return [
				"curl -fsSL https://pkgs.netbird.io/install.sh | sh",
				`netbird up --setup-key '${key}' --management-url '${context.baseUrl}' --hostname '${hostname}'${dns}${rosenpass}${iface} --allow-server-ssh=false`,
			].join(" && ");
		},

		leaveCommand() {
			return "netbird down; netbird status || true";
		},

		async removePeer(peerId: string) {
			await api(`/peers/${peerId}`, { method: "DELETE" });
		},

		async ensurePolicy(dryRun: boolean): Promise<PolicyPlan> {
			const plan: PolicyPlan = { create: [], keep: [], remove: [] };
			const control = await ensureGroup(groupNames.control, dryRun);
			const servers = await ensureGroup(groupNames.servers, dryRun);
			for (const [name, result] of [
				[groupNames.control, control],
				[groupNames.servers, servers],
			] as const) {
				(result.created ? plan.create : plan.keep).push(`group ${name}`);
			}
			if (dryRun && (!control.group || !servers.group)) {
				plan.create.push(
					`policy ${policyNames.controlToServers}`,
					`policy ${policyNames.swarm}`,
				);
				return plan;
			}
			const controlId = control.group?.id as string;
			const serversId = servers.group?.id as string;

			const existing = await api<NbPolicy[]>("/policies");
			const wanted = [
				{
					name: policyNames.controlToServers,
					rules: [
						rule(
							policyNames.controlToServers,
							[controlId],
							[serversId],
							"tcp",
							[context.settings.sshPort, 4500],
						),
					],
				},
				...(context.settings.swarmOverMesh
					? [
							{
								name: policyNames.swarm,
								rules: [
									rule(
										`${policyNames.swarm}-tcp`,
										[serversId],
										[serversId],
										"tcp",
										SWARM_PORTS.tcp,
									),
									rule(
										`${policyNames.swarm}-udp`,
										[serversId],
										[serversId],
										"udp",
										SWARM_PORTS.udp,
									),
								],
							},
						]
					: []),
			];

			for (const policy of wanted) {
				const found = existing.find((row) => row.name === policy.name);
				if (found && sameRules(found, policy.rules)) {
					plan.keep.push(`policy ${policy.name}`);
					continue;
				}
				if (found) {
					// Same name, different ports or groups: the SSH port changed.
					plan.create.push(`update policy ${policy.name}`);
					if (dryRun) continue;
					await api(`/policies/${found.id}`, {
						method: "PUT",
						body: JSON.stringify({
							name: policy.name,
							description: "Managed by Dokploy",
							enabled: true,
							rules: policy.rules.map((entry, index) => ({
								...entry,
								...(found.rules?.[index]?.id
									? { id: found.rules[index]?.id }
									: {}),
							})),
						}),
					});
					continue;
				}
				plan.create.push(`policy ${policy.name}`);
				if (dryRun) continue;
				await api("/policies", {
					method: "POST",
					body: JSON.stringify({
						name: policy.name,
						description: "Managed by Dokploy",
						enabled: true,
						rules: policy.rules,
					}),
				});
			}

			// A Dokploy policy that is no longer wanted, e.g. swarm turned off.
			for (const row of existing) {
				if (!row.name.startsWith(`${prefix}-`)) continue;
				if (wanted.some((policy) => policy.name === row.name)) continue;
				plan.remove.push(`policy ${row.name}`);
				if (!dryRun) await api(`/policies/${row.id}`, { method: "DELETE" });
			}
			return plan;
		},

		capabilities: () => ({
			devices: true,
			rename: true,
			approve: true,
			expiry: true,
			setGroups: true,
			setTags: false,
			groups: true,
			editGroups: true,
			rules: true,
			toggleRules: true,
			routes: true,
			toggleRoutes: true,
			dns: true,
			keys: true,
			postures: true,
			policy: true,
		}),

		async ensureControlPeer(peerId: string) {
			const control = await ensureGroup(groupNames.control, false);
			if (!control.group) return false;
			const full = await api<NbGroup>(`/groups/${control.group.id}`);
			const members = (full.peers ?? []).map((row) => row.id);
			if (members.includes(peerId)) return false;
			await api(`/groups/${control.group.id}`, {
				method: "PUT",
				body: JSON.stringify({
					name: full.name,
					peers: [...members, peerId],
				}),
			});
			return true;
		},

		async listDevices(): Promise<MeshDevice[]> {
			// Peers carry the IdP's opaque user id; show the person instead.
			const [rows, users] = await Promise.all([
				peers(),
				api<{ id: string; email?: string; name?: string }[]>("/users").catch(
					() => [],
				),
			]);
			const person = new Map(
				users.map((user) => [user.id, user.email || user.name || user.id]),
			);
			return rows.map((row) => ({
				id: row.id,
				name: row.name,
				ip: row.ip,
				hostname: row.dns_label,
				connected: !!row.connected,
				lastSeen: row.last_seen,
				version: row.version,
				os: row.os,
				groups: (row.groups ?? [])
					.filter((group) => group.name !== "All")
					.map((group) => ({ id: group.id, name: group.name })),
				tags: [],
				pending: !!row.approval_required,
				expiryDisabled:
					row.login_expiration_enabled === undefined
						? null
						: !row.login_expiration_enabled,
				user: row.user_id
					? (person.get(row.user_id) ?? row.user_id)
					: undefined,
			}));
		},

		async renameDevice(id, name) {
			await updatePeer(id, { name });
		},

		async approveDevice(id) {
			await updatePeer(id, { approval_required: false });
		},

		async setKeyExpiry(id, disabled) {
			await updatePeer(id, { login_expiration_enabled: !disabled });
		},

		async setDeviceGroups(id, groupIds) {
			const rows = await groups();
			const target = await peer(id);
			const current = new Set((target.groups ?? []).map((group) => group.id));
			const wanted = new Set(groupIds);
			for (const group of rows) {
				if (isSystemGroup(group)) continue;
				const has = current.has(group.id);
				const want = wanted.has(group.id);
				if (has === want) continue;
				const full = await api<NbGroup>(`/groups/${group.id}`);
				const members = (full.peers ?? []).map((row) => row.id);
				await api(`/groups/${group.id}`, {
					method: "PUT",
					body: JSON.stringify({
						name: full.name,
						peers: want
							? [...members, id]
							: members.filter((member) => member !== id),
					}),
				});
			}
		},

		async listGroups() {
			return (await groups()).map((group) => ({
				id: group.id,
				name: group.name,
				members: (group.peers ?? []).map((row) => ({
					id: row.id,
					name: row.name,
				})),
				readOnly: isSystemGroup(group),
			}));
		},

		async createGroup(name) {
			const created = await api<NbGroup>("/groups", {
				method: "POST",
				body: JSON.stringify({ name, peers: [] }),
			});
			return { id: created.id, name: created.name, members: [] };
		},

		async renameGroup(id, name) {
			const full = await api<NbGroup>(`/groups/${id}`);
			await api(`/groups/${id}`, {
				method: "PUT",
				body: JSON.stringify({
					name,
					peers: (full.peers ?? []).map((row) => row.id),
				}),
			});
		},

		async setGroupMembers(id, peerIds) {
			const full = await api<NbGroup>(`/groups/${id}`);
			await api(`/groups/${id}`, {
				method: "PUT",
				body: JSON.stringify({ name: full.name, peers: peerIds }),
			});
		},

		async deleteGroup(id) {
			await api(`/groups/${id}`, { method: "DELETE" });
		},

		async listRules() {
			const rows = await api<NbPolicy[]>("/policies");
			return rows.flatMap((policy) =>
				policy.rules.map((entry, index) => ({
					id: policy.id,
					name:
						policy.rules.length > 1
							? `${policy.name} · ${entry.name || index + 1}`
							: policy.name,
					enabled: policy.enabled && entry.enabled,
					sources: (entry.sources ?? []).map((ref) =>
						typeof ref === "string" ? ref : ref.name,
					),
					destinations: (entry.destinations ?? []).map((ref) =>
						typeof ref === "string" ? ref : ref.name,
					),
					ports: portsOf(entry).length
						? portsOf(entry)
						: [`${entry.protocol}:*`],
					action: entry.action,
					postureChecks: policy.source_posture_checks,
				})),
			);
		},

		async setRuleEnabled(id, enabled) {
			const policy = await api<NbPolicy>(`/policies/${id}`);
			await api(`/policies/${id}`, {
				method: "PUT",
				body: JSON.stringify({
					name: policy.name,
					description: policy.description ?? "",
					enabled,
					source_posture_checks: policy.source_posture_checks ?? [],
					rules: policy.rules.map((entry) => ({
						...entry,
						sources: (entry.sources ?? []).map(refId),
						destinations: (entry.destinations ?? []).map(refId),
					})),
				}),
			});
		},

		async listRoutes(): Promise<MeshRoute[]> {
			const [routes, networks, peerRows] = await Promise.all([
				optional<NbRoute[]>("/routes", []),
				optional<NbNetwork[]>("/networks", []),
				peers(),
			]);
			const peerName = (id?: string) =>
				peerRows.find((row) => row.id === id)?.name;
			return [
				...routes.map((route) => ({
					id: route.id,
					network: route.network ?? (route.domains ?? []).join(", "),
					description: route.description || route.network_id,
					enabled: route.enabled,
					deviceId: route.peer,
					deviceName: peerName(route.peer),
					exitNode: route.network === "0.0.0.0/0",
					pending: false,
					groups: route.groups,
				})),
				...networks.map((network) => ({
					id: `network:${network.id}`,
					network: network.name,
					description:
						network.description ||
						`${network.resources?.length ?? 0} resources, ${network.routers?.length ?? 0} routers`,
					enabled: true,
					exitNode: false,
					pending: false,
				})),
			];
		},

		async listProxies(): Promise<MeshProxy[]> {
			const services = await offered("/reverse-proxies/services", () =>
				api<NbProxyService[]>("/reverse-proxies/services"),
			);
			const needsPeers = services.some((service) =>
				(service.targets ?? []).some(
					(target) => target.target_type === "peer" && !target.host,
				),
			);
			const peerRows = needsPeers ? await peers() : [];
			return services
				.filter((service) => (service.mode ?? "http") === "http")
				.map((service) => ({
					id: service.id,
					domain: service.domain,
					enabled: service.enabled,
					private: Boolean(service.private),
					gated: authEnabled(service.auth),
					status: service.meta?.status ?? null,
					targets: (service.targets ?? []).map((target) => {
						const peer =
							target.target_type === "peer"
								? peerRows.find((row) => row.id === target.target_id)
								: undefined;
						return {
							type: target.target_type ?? "host",
							host: target.host || peer?.ip || null,
							port: target.port,
							protocol: target.protocol ?? "http",
							path: target.path || null,
							enabled: target.enabled !== false,
							...(peer ? { peerName: peer.name } : {}),
						};
					}),
				}));
		},

		async setRouteEnabled(route, enabled) {
			if (route.id.startsWith("network:")) {
				throw new MeshApiError(
					"Networks are turned on and off by their routers in NetBird",
				);
			}
			const current = await api<NbRoute>(`/routes/${route.id}`);
			const { id: _id, ...body } = current;
			await api(`/routes/${route.id}`, {
				method: "PUT",
				body: JSON.stringify({ ...body, enabled }),
			});
		},

		async getDns() {
			const groupsList = await groups();
			const groupName = (id: string) =>
				groupsList.find((group) => group.id === id)?.name ?? id;
			const rows = await optional<NbNameserverGroup[]>("/dns/nameservers", []);
			return {
				nameservers: rows.map((row) => ({
					id: row.id,
					name: row.name,
					servers: row.nameservers.map((server) =>
						server.port === 53 ? server.ip : `${server.ip}:${server.port}`,
					),
					domains: row.primary ? ["all domains"] : row.domains,
					enabled: row.enabled,
					groups: row.groups.map(groupName),
				})),
				searchDomains: rows
					.filter((row) => row.search_domains_enabled)
					.flatMap((row) => row.domains),
			};
		},

		async listKeys(): Promise<MeshKey[]> {
			const [rows, groupsList] = await Promise.all([
				api<NbSetupKey[]>("/setup-keys"),
				groups(),
			]);
			return rows.map((key) => ({
				id: key.id,
				name: key.name,
				reusable: key.type === "reusable",
				ephemeral: key.ephemeral,
				valid: key.valid,
				revoked: key.revoked,
				expiresAt: key.expires,
				usedTimes: key.used_times,
				assigns: (key.auto_groups ?? []).map(
					(id) => groupsList.find((group) => group.id === id)?.name ?? id,
				),
				createdAt: key.updated_at,
			}));
		},

		async createKey(input) {
			const created = await api<{ id?: string; key: string; expires: string }>(
				"/setup-keys",
				{
					method: "POST",
					body: JSON.stringify({
						name: input.name,
						type: input.reusable ? "reusable" : "one-off",
						expires_in: Math.min(
							MAX_KEY_SECONDS,
							Math.max(MIN_KEY_SECONDS, input.expiresInSeconds),
						),
						usage_limit: input.reusable ? 0 : 1,
						ephemeral: false,
						auto_groups: input.assigns,
					}),
				},
			);
			if (!created?.key)
				throw new MeshApiError("NetBird returned no setup key");
			return { id: created.id, key: created.key, expiresAt: created.expires };
		},

		async revokeKey(id) {
			const key = await api<NbSetupKey>(`/setup-keys/${id}`);
			await api(`/setup-keys/${id}`, {
				method: "PUT",
				body: JSON.stringify({
					revoked: true,
					auto_groups: key.auto_groups ?? [],
				}),
			});
		},

		async listPostures() {
			const [rows, policies] = await Promise.all([
				optional<NbPosture[]>("/posture-checks", []),
				api<NbPolicy[]>("/policies"),
			]);
			return rows.map((row) => ({
				id: row.id,
				name: row.name,
				description: row.description,
				checks: row.checks,
				usedBy: policies
					.filter((policy) => policy.source_posture_checks?.includes(row.id))
					.map((policy) => policy.name),
			}));
		},

		async createPosture(input) {
			const created = await offered("Device checks", () =>
				api<NbPosture>("/posture-checks", {
					method: "POST",
					body: JSON.stringify({
						name: input.name,
						description: input.description ?? "",
						checks: input.checks,
					}),
				}),
			);
			return {
				id: created.id,
				name: created.name,
				description: created.description,
				checks: created.checks,
			};
		},

		async attachPosture(postureId, ruleId) {
			const policy = await api<NbPolicy>(`/policies/${ruleId}`);
			const checks = new Set(policy.source_posture_checks ?? []);
			checks.add(postureId);
			await api(`/policies/${ruleId}`, {
				method: "PUT",
				body: JSON.stringify({
					name: policy.name,
					description: policy.description ?? "",
					enabled: policy.enabled,
					source_posture_checks: [...checks],
					rules: policy.rules.map((entry) => ({
						...entry,
						sources: (entry.sources ?? []).map(refId),
						destinations: (entry.destinations ?? []).map(refId),
					})),
				}),
			});
		},

		async readPolicy() {
			const { content, version } = await readDocument();
			return { format: "network-json", content, version };
		},

		async validatePolicy(content) {
			return readNetworkJson(content, await state()).problems;
		},

		async writePolicy(content, version) {
			const { current, version: now } = await readDocument();
			if (version && now !== version) {
				throw new MeshApiError(
					"The network changed since it was read; reload it and try again",
					412,
				);
			}
			const { doc, problems } = readNetworkJson(content, current);
			if (!doc) throw new MeshApiError(problems.join("; "));
			const { calls, known } = planNetworkApply(current, doc);
			for (const call of calls) {
				const body = call.resolve ? call.resolve(known) : call.body;
				const created = await api<{ id?: string; name?: string } | null>(
					call.path,
					{
						method: call.method,
						...(body === undefined ? {} : { body: JSON.stringify(body) }),
					},
				);
				if (call.method === "POST" && created?.id && created.name) {
					const kind =
						call.path === "/groups"
							? "group"
							: call.path === "/posture-checks"
								? "posture"
								: null;
					if (kind) known.set(`${kind}:${created.name}`, created.id);
				}
			}
			return { version: (await readDocument()).version };
		},

		async planPolicy(content: string) {
			const current = await state();
			const { doc, problems } = readNetworkJson(content, current);
			if (!doc) return { changes: [], problems };
			return {
				changes: planNetworkApply(current, doc).calls.map((call) => call.label),
				problems,
			};
		},
	};
};

/** Approves a peer when the NetBird account requires approval. */
export const approveNetbirdPeer = async (
	context: ProviderContext,
	peerId: string,
) => {
	await netbird(context).approveDevice?.(peerId);
};
