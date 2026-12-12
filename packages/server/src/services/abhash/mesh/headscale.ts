import { parseHujson } from "./hujson";
import {
	contentHash,
	controlGrant,
	dokployTags,
	swarmGrant,
	type TsPolicy,
} from "./policy-guard";
import { postureRows, ruleRows, tagGroups } from "./tailscale";
import {
	type EnrollmentKey,
	MeshApiError,
	type MeshDevice,
	type MeshKey,
	MeshNotOffered,
	type MeshPeer,
	type MeshProvider,
	type MeshRoute,
	offered,
	type PolicyPlan,
	type ProviderContext,
	request,
} from "./types";

type HsNode = {
	id: string;
	name: string;
	givenName?: string;
	ipAddresses?: string[];
	online?: boolean;
	lastSeen?: string;
	expiry?: string;
	user?: { id?: string; name?: string };
	/** 0.28 and later. */
	tags?: string[];
	/** Up to 0.27. */
	forcedTags?: string[];
	validTags?: string[];
	/** 0.26 and later; older versions have a separate routes API. */
	availableRoutes?: string[];
	approvedRoutes?: string[];
};

type HsRoute = {
	id: string;
	node?: { id: string; givenName?: string; name?: string };
	prefix: string;
	advertised?: boolean;
	enabled?: boolean;
};

type HsKey = {
	id?: string;
	key?: string;
	user?: { id?: string; name?: string } | string;
	reusable?: boolean;
	ephemeral?: boolean;
	used?: boolean;
	expiration?: string;
	createdAt?: string;
	aclTags?: string[];
};

type HsUser = { id: string; name: string };

const EXIT_ROUTES = ["0.0.0.0/0", "::/0"];

const nodeTags = (node: HsNode) => [
	...new Set([
		...(node.tags ?? []),
		...(node.forcedTags ?? []),
		...(node.validTags ?? []),
	]),
];

const FILE_MODE =
	"Headscale reads its policy from a file (policy.mode: file), so it can only be read here. Switch to policy.mode: database to edit it from Dokploy.";

/**
 * The Tailscale client against a self-hosted Headscale. Policy stays with
 * you: Dokploy shows the grants to paste rather than writing your policy
 * file, so it can never break access you set up by hand.
 */
export const headscale = (context: ProviderContext): MeshProvider => {
	const api = <T>(path: string, init: RequestInit = {}) =>
		request<T>(context, `/api/v1${path}`, { ...init, auth: "bearer" });
	const prefix = context.settings.groupPrefix || "dokploy";
	const tag = `tag:${prefix}-server`;
	const user = prefix;
	const tags = dokployTags(prefix);
	const nodes = async () =>
		(await api<{ nodes?: HsNode[] }>("/node")).nodes ?? [];
	const nodeName = (node: HsNode) => node.givenName || node.name;
	const post = (path: string, body?: unknown) =>
		api(path, {
			method: "POST",
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});

	const users = async () =>
		(await api<{ users?: HsUser[] }>("/user")).users ?? [];

	/** 0.26 and later take the user's id; older versions its name. */
	const withUser = async <T>(run: (value: string) => Promise<T>) => {
		const found = (await users().catch(() => [])).find(
			(row) => row.name === user,
		);
		if (!found) return run(user);
		try {
			return await run(found.id);
		} catch (error) {
			if (error instanceof MeshApiError && error.status !== 401)
				return run(user);
			throw error;
		}
	};

	const allKeys = async (): Promise<HsKey[]> => {
		try {
			return (
				(await api<{ preAuthKeys?: HsKey[] }>("/preauthkey")).preAuthKeys ?? []
			);
		} catch (error) {
			if (!(error instanceof MeshApiError) || error.status === 401) throw error;
		}
		const lists = await Promise.all(
			(await users()).map(async (row) => {
				const byId = await api<{ preAuthKeys?: HsKey[] }>(
					`/preauthkey?user=${encodeURIComponent(row.id)}`,
				).catch(() =>
					api<{ preAuthKeys?: HsKey[] }>(
						`/preauthkey?user=${encodeURIComponent(row.name)}`,
					),
				);
				return (byId.preAuthKeys ?? []).map((key) => ({
					...key,
					user: key.user ?? row,
				}));
			}),
		);
		return lists.flat();
	};

	const readPolicyRaw = async () => {
		try {
			const result = await api<{ policy?: string; updatedAt?: string }>(
				"/policy",
			);
			const content = result.policy ?? "";
			return {
				content,
				updatedAt: result.updatedAt,
				version: result.updatedAt ?? contentHash(content),
				empty: false,
			};
		} catch (error) {
			// Database mode before anyone saved a policy.
			if (
				error instanceof MeshApiError &&
				/acl policy not found/i.test(error.message)
			) {
				return {
					content: "",
					updatedAt: undefined,
					version: contentHash(""),
					empty: true,
				};
			}
			throw error;
		}
	};

	return {
		kind: "headscale",

		async test() {
			const nodes = await api<{ nodes: HsNode[] }>("/node");
			const count = nodes.nodes?.length ?? 0;
			return {
				ok: true,
				detail: `Reachable, ${count} node${count === 1 ? "" : "s"} registered`,
			};
		},

		async listPeers(): Promise<MeshPeer[]> {
			return (await nodes()).map((node) => ({
				id: node.id,
				name: node.givenName || node.name,
				ip: node.ipAddresses?.[0] ?? "",
				hostname: node.name,
				connected: !!node.online,
				lastSeen: node.lastSeen,
			}));
		},

		async createEnrollmentKey(): Promise<EnrollmentKey> {
			const expiration = new Date(Date.now() + 3_600_000).toISOString();
			const created = await withUser((value) =>
				api<{ preAuthKey?: { key: string } }>("/preauthkey", {
					method: "POST",
					body: JSON.stringify({
						user: value,
						reusable: false,
						ephemeral: false,
						expiration,
						aclTags: [tag],
					}),
				}),
			);
			const key = created?.preAuthKey?.key;
			if (!key) throw new MeshApiError("Headscale returned no pre-auth key");
			return { key, expiresAt: expiration };
		},

		joinCommand(key: string, hostname: string) {
			const dns = context.settings.manageDns ? "" : " --accept-dns=false";
			return [
				"curl -fsSL https://tailscale.com/install.sh | sh",
				`tailscale up --login-server '${context.baseUrl}' --authkey '${key}' --hostname '${hostname}' --advertise-tags '${tag}'${dns} --ssh=false`,
			].join(" && ");
		},

		leaveCommand() {
			return "tailscale logout || true; tailscale down || true";
		},

		async removePeer(peerId: string) {
			await api(`/node/${peerId}`, { method: "DELETE" });
		},

		async ensurePolicy(): Promise<PolicyPlan> {
			// Snippet mode only: Dokploy never writes a Headscale policy.
			return {
				create: [],
				keep: [`tag ${tag} (assigned to the servers Dokploy enrolls)`],
				remove: [],
			};
		},

		capabilities: () => ({
			devices: true,
			rename: true,
			approve: false,
			// Headscale's expire call ends the session at once on versions
			// without `disableExpiry`, so Dokploy never calls it.
			expiry: false,
			setGroups: false,
			setTags: true,
			groups: true,
			editGroups: false,
			rules: true,
			toggleRules: false,
			routes: true,
			toggleRoutes: true,
			dns: true,
			keys: true,
			postures: true,
			policy: true,
		}),

		async ensureControlPeer(peerId: string) {
			const node = (await nodes()).find((row) => row.id === peerId);
			if (!node) return false;
			const current = nodeTags(node);
			if (current.includes(tags.control)) return false;
			await post(`/node/${peerId}/tags`, { tags: [...current, tags.control] });
			return true;
		},

		async listDevices(): Promise<MeshDevice[]> {
			return (await nodes()).map((node) => ({
				id: node.id,
				name: nodeName(node),
				ip:
					node.ipAddresses?.find((ip) => !ip.includes(":")) ??
					node.ipAddresses?.[0] ??
					"",
				hostname: node.name,
				connected: !!node.online,
				lastSeen: node.lastSeen,
				groups: [],
				tags: nodeTags(node),
				pending: false,
				expiryDisabled: !node.expiry || node.expiry.startsWith("0001-01-01"),
				expiresAt:
					node.expiry && !node.expiry.startsWith("0001-01-01")
						? node.expiry
						: undefined,
				user: node.user?.name,
			}));
		},

		async renameDevice(id, name) {
			await post(`/node/${id}/rename/${encodeURIComponent(name)}`);
		},

		async setDeviceTags(id, list) {
			await post(`/node/${id}/tags`, { tags: list });
		},

		async listGroups() {
			const [policy, list] = await Promise.all([
				readPolicyRaw().catch(() => ({ content: "{}" })),
				nodes(),
			]);
			return tagGroups(
				parseHujson<TsPolicy>(policy.content || "{}") ?? {},
				list.map((node) => ({
					id: node.id,
					name: nodeName(node),
					tags: nodeTags(node),
				})),
			);
		},

		async listRules() {
			return ruleRows((await readPolicyRaw()).content || "{}");
		},

		async listRoutes(): Promise<MeshRoute[]> {
			const list = await nodes();
			if (list.some((node) => node.availableRoutes !== undefined)) {
				return list.flatMap((node) => {
					const approved = node.approvedRoutes ?? [];
					const available = node.availableRoutes ?? [];
					const rows: MeshRoute[] = available
						.filter((route) => !EXIT_ROUTES.includes(route))
						.map((route) => ({
							id: `${node.id}:${route}`,
							network: route,
							enabled: approved.includes(route),
							pending: !approved.includes(route),
							deviceId: node.id,
							deviceName: nodeName(node),
							exitNode: false,
						}));
					if (available.some((route) => EXIT_ROUTES.includes(route))) {
						const on = EXIT_ROUTES.some((route) => approved.includes(route));
						rows.push({
							id: `${node.id}:exit`,
							network: "Exit node",
							enabled: on,
							pending: !on,
							deviceId: node.id,
							deviceName: nodeName(node),
							exitNode: true,
						});
					}
					return rows;
				});
			}
			const { routes } = await offered("Routes", () =>
				api<{ routes?: HsRoute[] }>("/routes"),
			);
			return (routes ?? []).map((route) => ({
				id: route.id,
				network: EXIT_ROUTES.includes(route.prefix)
					? "Exit node"
					: route.prefix,
				enabled: !!route.enabled,
				pending: !route.enabled,
				deviceId: route.node?.id,
				deviceName: route.node?.givenName || route.node?.name,
				exitNode: EXIT_ROUTES.includes(route.prefix),
			}));
		},

		async setRouteEnabled(route, enabled) {
			const node = route.deviceId
				? (await nodes()).find((row) => row.id === route.deviceId)
				: undefined;
			if (node?.availableRoutes !== undefined) {
				const touched = route.exitNode ? EXIT_ROUTES : [route.network];
				const current = node.approvedRoutes ?? [];
				const next = enabled
					? [...new Set([...current, ...touched])]
					: current.filter((entry) => !touched.includes(entry));
				await post(`/node/${node.id}/approve_routes`, { routes: next });
				return;
			}
			await offered("Routes", () =>
				post(`/routes/${route.id}/${enabled ? "enable" : "disable"}`),
			);
		},

		async getDns() {
			return {
				nameservers: [],
				searchDomains: [],
				note: "Headscale keeps DNS in its config file (the dns: section of config.yaml). Change it there and restart Headscale.",
			};
		},

		async listKeys(): Promise<MeshKey[]> {
			return (await allKeys()).map((key) => {
				const expired = key.expiration
					? new Date(key.expiration).getTime() < Date.now()
					: false;
				const owner = typeof key.user === "string" ? key.user : key.user?.name;
				return {
					id: key.id ?? contentHash(key.key ?? ""),
					name: owner
						? `${owner} key ${key.id ?? ""}`.trim()
						: `Key ${key.id ?? ""}`,
					reusable: !!key.reusable,
					ephemeral: !!key.ephemeral,
					valid: !expired && !(key.used && !key.reusable),
					expiresAt: key.expiration,
					usedTimes: key.used ? 1 : 0,
					assigns: key.aclTags ?? [],
					createdAt: key.createdAt,
				};
			});
		},

		async createKey(input) {
			const expiration = new Date(
				Date.now() + input.expiresInSeconds * 1000,
			).toISOString();
			const created = await withUser((value) =>
				api<{ preAuthKey?: { id?: string; key: string } }>("/preauthkey", {
					method: "POST",
					body: JSON.stringify({
						user: value,
						reusable: input.reusable,
						ephemeral: false,
						expiration,
						aclTags: input.assigns,
					}),
				}),
			);
			const key = created?.preAuthKey?.key;
			if (!key) throw new MeshApiError("Headscale returned no pre-auth key");
			return { id: created.preAuthKey?.id, key, expiresAt: expiration };
		},

		async revokeKey(id) {
			try {
				await post("/preauthkey/expire", { id });
				return;
			} catch (error) {
				if (!(error instanceof MeshApiError) || error.status === 401)
					throw error;
			}
			// Before 0.28 a key is expired by its user and full value.
			const key = (await allKeys()).find((row) => row.id === id);
			if (!key?.key) throw new MeshApiError("Key not found");
			const owner =
				typeof key.user === "string"
					? key.user
					: (key.user?.id ?? key.user?.name);
			await post("/preauthkey/expire", { user: owner, key: key.key });
		},

		async listPostures() {
			return postureRows(
				parseHujson<TsPolicy>((await readPolicyRaw()).content || "{}") ?? {},
			);
		},

		async readPolicy() {
			const { content, updatedAt, version, empty } = await readPolicyRaw();
			return {
				format: "hujson",
				content,
				version,
				...(updatedAt || empty ? {} : { readOnly: FILE_MODE }),
			};
		},

		async validatePolicy(content) {
			try {
				await post("/policy/check", { policy: content });
				return [];
			} catch (error) {
				if (error instanceof MeshApiError && error.status === 404) return [];
				if (error instanceof MeshNotOffered) return [];
				if (error instanceof MeshApiError) return [error.message];
				throw error;
			}
		},

		async writePolicy(content, version) {
			const current = await readPolicyRaw();
			if (version && current.version !== version) {
				throw new MeshApiError(
					"The Headscale policy changed since it was read; reload it and try again",
					412,
				);
			}
			try {
				await api("/policy", {
					method: "PUT",
					body: JSON.stringify({ policy: content }),
				});
			} catch (error) {
				if (
					error instanceof MeshApiError &&
					/modes other than/.test(error.message)
				) {
					throw new MeshApiError(FILE_MODE, 409);
				}
				throw error;
			}
			return { version: (await readPolicyRaw()).version };
		},
	};
};

/** The grants to paste into a Headscale policy, shown next to the provider. */
export const headscalePolicySnippet = (
	prefix: string,
	sshPort: number,
	swarmOverMesh = false,
) =>
	JSON.stringify(
		{
			tagOwners: {
				[`tag:${prefix}-control`]: [`${prefix}@`],
				[`tag:${prefix}-server`]: [`${prefix}@`],
			},
			grants: [
				controlGrant(prefix, sshPort),
				...(swarmOverMesh ? [swarmGrant(prefix)] : []),
			],
		},
		null,
		2,
	);
