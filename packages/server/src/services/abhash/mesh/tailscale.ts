import {
	addToArray,
	addToObject,
	elementLines,
	parseHujson,
	removeFromArray,
} from "./hujson";
import {
	controlGrant,
	describeGrant,
	dokployTags,
	isDokployGrant,
	sameGrant,
	swarmGrant,
	type TsGrant,
	type TsPolicy,
} from "./policy-guard";
import {
	type EnrollmentKey,
	MeshApiError,
	type MeshDevice,
	type MeshGroup,
	type MeshKey,
	type MeshPeer,
	type MeshPosture,
	type MeshProvider,
	type MeshRoute,
	type MeshRule,
	offered,
	type PolicyPlan,
	type ProviderContext,
	request,
	send,
} from "./types";

export const TAILSCALE_API_URL = "https://api.tailscale.com";

type TsDevice = {
	id: string;
	nodeId?: string;
	name?: string;
	hostname?: string;
	addresses?: string[];
	clientVersion?: string;
	os?: string;
	connectedToControl?: boolean;
	lastSeen?: string;
	authorized?: boolean;
	tags?: string[];
	keyExpiryDisabled?: boolean;
	expires?: string;
	user?: string;
	advertisedRoutes?: string[];
	enabledRoutes?: string[];
};

type TsKey = {
	id: string;
	description?: string;
	created?: string;
	expires?: string;
	revoked?: string;
	invalid?: boolean;
	keyType?: string;
	capabilities?: {
		devices?: {
			create?: {
				reusable?: boolean;
				ephemeral?: boolean;
				preauthorized?: boolean;
				tags?: string[];
			};
		};
	};
};

const EXIT_ROUTES = ["0.0.0.0/0", "::/0"];

export const ruleRows = (text: string): MeshRule[] => {
	const rows: MeshRule[] = [];
	elementLines(text, "grants").forEach((entry, index) => {
		const grant = entry.value as TsGrant & { app?: unknown };
		rows.push({
			id: `grant-${index}`,
			name: `Grant ${index + 1}`,
			enabled: true,
			sources: grant.src ?? [],
			destinations: grant.dst ?? [],
			ports: grant.ip ?? (grant.app ? ["app"] : []),
			action: "accept",
			lines: { from: entry.from, to: entry.to },
			postureChecks: Array.isArray(grant.srcPosture)
				? (grant.srcPosture as string[])
				: undefined,
		});
	});
	elementLines(text, "acls").forEach((entry, index) => {
		const acl = entry.value as NonNullable<TsPolicy["acls"]>[number];
		rows.push({
			id: `acl-${index}`,
			name: `ACL ${index + 1}`,
			enabled: true,
			sources: acl.src ?? [],
			destinations: (acl.dst ?? []).map((dst) => dst.replace(/:[^:]*$/, "")),
			ports: (acl.dst ?? []).map(
				(dst) => `${acl.proto ?? "any"}:${dst.split(":").pop() ?? "*"}`,
			),
			action: acl.action ?? "accept",
			lines: { from: entry.from, to: entry.to },
		});
	});
	return rows;
};

/** Tags and their owners from the policy, with the devices that carry them. */
export const tagGroups = (
	policy: TsPolicy,
	devices: { id: string; name: string; tags: string[] }[],
): MeshGroup[] => {
	const tags = new Set([
		...Object.keys(policy.tagOwners ?? {}),
		...devices.flatMap((device) => device.tags),
	]);
	return [...tags].sort().map((tag) => ({
		id: tag,
		name: tag,
		members: devices
			.filter((device) => device.tags.includes(tag))
			.map((device) => ({ id: device.id, name: device.name })),
		fromPolicy: true,
		readOnly: true,
	}));
};

export const postureRows = (policy: TsPolicy): MeshPosture[] =>
	Object.entries(policy.postures ?? {}).map(([name, rules]) => ({
		id: name,
		name,
		checks: { rules },
		usedBy: (policy.grants ?? [])
			.filter(
				(grant) =>
					Array.isArray(grant.srcPosture) &&
					(grant.srcPosture as string[]).includes(name),
			)
			.map(describeGrant),
	}));

/** True when HuJSON text has a comment outside of a string. */
export const hasHujsonComments = (text: string) => {
	let inString = false;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (inString) {
			if (char === "\\") i++;
			else if (char === '"') inString = false;
			continue;
		}
		if (char === '"') inString = true;
		else if (char === "/" && (text[i + 1] === "/" || text[i + 1] === "*")) {
			return true;
		}
	}
	return false;
};

/**
 * Hosted Tailscale through API v2. The policy file is shared with whatever
 * the tailnet already has, so Dokploy only adds its own tags and grants and
 * only removes grants shaped exactly like the ones it writes.
 */
export const tailscale = (context: ProviderContext): MeshProvider => {
	// "-" is the tailnet the API token belongs to.
	const tailnet = "/tailnet/-";
	const api = <T>(path: string, init: RequestInit & { raw?: boolean } = {}) =>
		request<T>(context, `/api/v2${path}`, { ...init, auth: "bearer" });
	const prefix = context.settings.groupPrefix || "dokploy";
	const tags = dokployTags(prefix);
	const isDokployShaped = (grant: TsGrant) => isDokployGrant(prefix, grant);

	const devices = async (all = false) =>
		(
			await api<{ devices?: TsDevice[] }>(
				`${tailnet}/devices${all ? "?fields=all" : ""}`,
			)
		).devices ?? [];

	const toPeer = (device: TsDevice): MeshPeer => ({
		id: device.nodeId || device.id,
		// `name` is the MagicDNS name; its first label is the machine name
		// the admin console shows, which is what `--hostname` sets.
		name: device.name?.split(".")[0] || device.hostname || device.id,
		ip:
			device.addresses?.find((address) => !address.includes(":")) ??
			device.addresses?.[0] ??
			"",
		hostname: device.name,
		connected: !!device.connectedToControl,
		lastSeen: device.lastSeen,
		version: device.clientVersion,
		os: device.os,
	});

	const readHujson = async () => {
		const { data, headers } = await send<string>(
			context,
			`/api/v2${tailnet}/acl`,
			{ auth: "bearer", raw: true, headers: { accept: "application/hujson" } },
		);
		return { text: data ?? "{}", etag: headers.get("etag") ?? "" };
	};

	const writeHujson = async (text: string, etag: string) => {
		try {
			const { headers } = await send<unknown>(
				context,
				`/api/v2${tailnet}/acl`,
				{
					auth: "bearer",
					method: "POST",
					headers: {
						"content-type": "application/hujson",
						accept: "application/hujson",
						...(etag ? { "if-match": etag } : {}),
					},
					body: text,
					raw: true,
				},
			);
			return headers.get("etag") ?? "";
		} catch (error) {
			if (error instanceof MeshApiError && error.status === 412) {
				throw new MeshApiError(
					"The tailnet policy changed since it was read; reload it and try again",
					412,
				);
			}
			throw error;
		}
	};

	const post = (path: string, body: unknown) =>
		api(path, { method: "POST", body: JSON.stringify(body) });

	return {
		kind: "tailscale",

		async test() {
			const count = (await devices()).length;
			return {
				ok: true,
				detail: `Reachable, ${count} device${count === 1 ? "" : "s"} in the tailnet`,
			};
		},

		async listPeers(): Promise<MeshPeer[]> {
			return (await devices()).map(toPeer);
		},

		async createEnrollmentKey(name: string): Promise<EnrollmentKey> {
			const created = await api<{ key?: string; expires?: string }>(
				`${tailnet}/keys`,
				{
					method: "POST",
					body: JSON.stringify({
						keyType: "auth",
						// Tailscale allows 50 letters, digits, hyphens and spaces.
						description: name.replace(/[^A-Za-z0-9 -]/g, "-").slice(0, 50),
						expirySeconds: 3600,
						capabilities: {
							devices: {
								create: {
									reusable: false,
									ephemeral: false,
									preauthorized: true,
									tags: [tags.server],
								},
							},
						},
					}),
				},
			);
			if (!created?.key)
				throw new MeshApiError("Tailscale returned no auth key");
			return { key: created.key, expiresAt: created.expires };
		},

		joinCommand(key: string, hostname: string) {
			const dns = context.settings.manageDns ? "" : " --accept-dns=false";
			return [
				"curl -fsSL https://tailscale.com/install.sh | sh",
				`tailscale up --auth-key='${key}' --hostname='${hostname}'${dns} --ssh=false`,
			].join(" && ");
		},

		leaveCommand() {
			return "tailscale logout || true; tailscale down || true";
		},

		async removePeer(peerId: string) {
			await api(`/device/${encodeURIComponent(peerId)}`, { method: "DELETE" });
		},

		async ensurePolicy(dryRun: boolean): Promise<PolicyPlan> {
			const plan: PolicyPlan = { create: [], keep: [], remove: [] };
			const { text, etag } = await readHujson();
			const policy = parseHujson<TsPolicy>(text) ?? {};
			let next = text;

			for (const tag of [tags.control, tags.server]) {
				if (policy.tagOwners?.[tag]) {
					plan.keep.push(`tag ${tag}`);
					continue;
				}
				plan.create.push(`tag ${tag}`);
				// `[]` is shorthand for admins only.
				next = addToObject(next, "tagOwners", tag, []);
			}

			const wanted = [
				controlGrant(prefix, context.settings.sshPort),
				...(context.settings.swarmOverMesh ? [swarmGrant(prefix)] : []),
			];
			const existing = policy.grants ?? [];
			const doomed = existing.filter(
				(grant) =>
					isDokployShaped(grant) &&
					!wanted.some((want) => sameGrant(want, grant)),
			);
			for (const grant of doomed) plan.remove.push(describeGrant(grant));
			if (doomed.length > 0) {
				next = removeFromArray(next, "grants", (value) =>
					doomed.some((grant) => sameGrant(grant, value as TsGrant)),
				);
			}
			for (const want of wanted) {
				if (existing.some((grant) => sameGrant(grant, want))) {
					plan.keep.push(describeGrant(want));
					continue;
				}
				plan.create.push(describeGrant(want));
				next = addToArray(next, "grants", want);
			}

			if (plan.create.length === 0 && plan.remove.length === 0) return plan;
			if (dryRun) return plan;
			await writeHujson(next, etag);
			return plan;
		},

		capabilities: () => ({
			devices: true,
			rename: true,
			approve: true,
			expiry: true,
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
			const device = (await devices(true)).find(
				(row) => (row.nodeId || row.id) === peerId,
			);
			if (!device) return false;
			const current = device.tags ?? [];
			if (current.includes(tags.control)) return false;
			await post(`/device/${encodeURIComponent(peerId)}/tags`, {
				tags: [...current, tags.control],
			});
			return true;
		},

		async listDevices(): Promise<MeshDevice[]> {
			return (await devices(true)).map((device) => ({
				...toPeer(device),
				groups: [],
				tags: device.tags ?? [],
				pending: device.authorized === false,
				expiryDisabled:
					device.keyExpiryDisabled === undefined
						? null
						: device.keyExpiryDisabled,
				expiresAt: device.expires,
				user: device.user,
			}));
		},

		async renameDevice(id, name) {
			await post(`/device/${encodeURIComponent(id)}/name`, { name });
		},

		async approveDevice(id) {
			await post(`/device/${encodeURIComponent(id)}/authorized`, {
				authorized: true,
			});
		},

		async setKeyExpiry(id, disabled) {
			await post(`/device/${encodeURIComponent(id)}/key`, {
				keyExpiryDisabled: disabled,
			});
		},

		async setDeviceTags(id, list) {
			await post(`/device/${encodeURIComponent(id)}/tags`, { tags: list });
		},

		async listGroups() {
			const [{ text }, list] = await Promise.all([readHujson(), devices(true)]);
			return tagGroups(
				parseHujson<TsPolicy>(text) ?? {},
				list.map((device) => ({
					id: device.nodeId || device.id,
					name: toPeer(device).name,
					tags: device.tags ?? [],
				})),
			);
		},

		async listRules() {
			return ruleRows((await readHujson()).text);
		},

		async listRoutes(): Promise<MeshRoute[]> {
			const rows: MeshRoute[] = [];
			for (const device of await devices(true)) {
				const id = device.nodeId || device.id;
				const name = toPeer(device).name;
				const enabled = device.enabledRoutes ?? [];
				const advertised = device.advertisedRoutes ?? [];
				const subnets = advertised.filter(
					(route) => !EXIT_ROUTES.includes(route),
				);
				for (const route of subnets) {
					rows.push({
						id: `${id}:${route}`,
						network: route,
						enabled: enabled.includes(route),
						pending: !enabled.includes(route),
						deviceId: id,
						deviceName: name,
						exitNode: false,
					});
				}
				if (advertised.some((route) => EXIT_ROUTES.includes(route))) {
					const on = EXIT_ROUTES.some((route) => enabled.includes(route));
					rows.push({
						id: `${id}:exit`,
						network: "Exit node",
						enabled: on,
						pending: !on,
						deviceId: id,
						deviceName: name,
						exitNode: true,
					});
				}
			}
			return rows;
		},

		async setRouteEnabled(route, enabled) {
			if (!route.deviceId) throw new MeshApiError("This route has no device");
			const path = `/device/${encodeURIComponent(route.deviceId)}/routes`;
			const current =
				(await api<{ enabledRoutes?: string[] }>(path)).enabledRoutes ?? [];
			const touched = route.exitNode ? EXIT_ROUTES : [route.network];
			const next = enabled
				? [...new Set([...current, ...touched])]
				: current.filter((entry) => !touched.includes(entry));
			await post(path, { routes: next });
		},

		async getDns() {
			const [nameservers, preferences, searchPaths] = await Promise.all([
				api<{ dns?: string[] }>(`${tailnet}/dns/nameservers`),
				offered("DNS preferences", () =>
					api<{ magicDNS?: boolean }>(`${tailnet}/dns/preferences`),
				).catch(() => ({ magicDNS: undefined })),
				offered("Search paths", () =>
					api<{ searchPaths?: string[] }>(`${tailnet}/dns/searchpaths`),
				).catch(() => ({ searchPaths: [] as string[] })),
			]);
			return {
				nameservers: (nameservers.dns ?? []).length
					? [
							{
								id: "global",
								name: "Global nameservers",
								servers: nameservers.dns ?? [],
								domains: [],
								enabled: true,
							},
						]
					: [],
				searchDomains: searchPaths.searchPaths ?? [],
				magicDns: preferences.magicDNS,
			};
		},

		async listKeys(): Promise<MeshKey[]> {
			const { keys } = await api<{ keys?: TsKey[] }>(
				`${tailnet}/keys?all=true`,
			);
			const detailed = await Promise.all(
				(keys ?? []).map((key) =>
					api<TsKey>(`${tailnet}/keys/${encodeURIComponent(key.id)}`).catch(
						() => key,
					),
				),
			);
			return detailed
				.filter((key) => !key.keyType || key.keyType === "auth")
				.map((key) => {
					const create = key.capabilities?.devices?.create;
					const expired = key.expires
						? new Date(key.expires).getTime() < Date.now()
						: false;
					return {
						id: key.id,
						name: key.description || key.id,
						reusable: !!create?.reusable,
						ephemeral: !!create?.ephemeral,
						valid: !key.revoked && !key.invalid && !expired,
						revoked: !!key.revoked,
						expiresAt: key.expires,
						assigns: create?.tags ?? [],
						createdAt: key.created,
					};
				});
		},

		async createKey(input) {
			const created = await api<{
				id?: string;
				key?: string;
				expires?: string;
			}>(`${tailnet}/keys`, {
				method: "POST",
				body: JSON.stringify({
					keyType: "auth",
					description: input.name.replace(/[^A-Za-z0-9 -]/g, "-").slice(0, 50),
					expirySeconds: input.expiresInSeconds,
					capabilities: {
						devices: {
							create: {
								reusable: input.reusable,
								ephemeral: false,
								preauthorized: true,
								tags: input.assigns,
							},
						},
					},
				}),
			});
			if (!created?.key)
				throw new MeshApiError("Tailscale returned no auth key");
			return { id: created.id, key: created.key, expiresAt: created.expires };
		},

		async revokeKey(id) {
			await api(`${tailnet}/keys/${encodeURIComponent(id)}`, {
				method: "DELETE",
			});
		},

		async listPostures() {
			return postureRows(
				parseHujson<TsPolicy>((await readHujson()).text) ?? {},
			);
		},

		async readPolicy() {
			const { text, etag } = await readHujson();
			return { format: "hujson", content: text, version: etag };
		},

		async validatePolicy(content) {
			const result = await send<{
				message?: string;
				data?: { user?: string; errors?: string[] }[];
			}>(context, `/api/v2${tailnet}/acl/validate`, {
				auth: "bearer",
				method: "POST",
				headers: { "content-type": "application/hujson" },
				body: content,
			});
			const entries = result.data?.data ?? [];
			// Warnings come back the same way as errors but don't block a save.
			const problems = [
				...(result.data?.message &&
				!entries.length &&
				!/warning/i.test(result.data.message)
					? [result.data.message]
					: []),
				...entries.flatMap((entry) =>
					(entry.errors ?? []).map((error) =>
						entry.user ? `${entry.user}: ${error}` : error,
					),
				),
			];
			return problems;
		},

		async writePolicy(content, version) {
			return { version: await writeHujson(content, version) };
		},
	};
};
