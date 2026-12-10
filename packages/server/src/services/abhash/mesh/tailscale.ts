import {
	type EnrollmentKey,
	MeshApiError,
	type MeshPeer,
	type MeshProvider,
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
};

type TsGrant = {
	src?: string[];
	dst?: string[];
	ip?: string[];
	[key: string]: unknown;
};

type TsPolicy = {
	tagOwners?: Record<string, string[]>;
	grants?: TsGrant[];
	[key: string]: unknown;
};

const SWARM_IP = ["tcp:2377", "tcp:7946", "udp:7946", "udp:4789"];

const sameSet = (a: string[] = [], b: string[] = []) =>
	a.length === b.length &&
	[...a].sort().join("\n") === [...b].sort().join("\n");

const sameGrant = (a: TsGrant, b: TsGrant) =>
	sameSet(a.src, b.src) && sameSet(a.dst, b.dst) && sameSet(a.ip, b.ip);

const describeGrant = (grant: TsGrant) =>
	`grant ${(grant.src ?? []).join(", ")} to ${(grant.dst ?? []).join(", ")} (${(grant.ip ?? []).join(", ")})`;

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
	const tags = {
		control: `tag:${prefix}-control`,
		server: `tag:${prefix}-server`,
	};

	const controlGrant = (sshPort: number): TsGrant => ({
		src: [tags.control],
		dst: [tags.server],
		ip: [`tcp:${sshPort}`, "tcp:4500"],
	});
	const swarmGrant: TsGrant = {
		src: [tags.server],
		dst: [tags.server],
		ip: SWARM_IP,
	};

	/**
	 * A grant Dokploy could have written: the control grant for any SSH port,
	 * or the swarm grant, and nothing extra like `app`, `via` or posture.
	 */
	const isDokployShaped = (grant: TsGrant) => {
		const keys = Object.keys(grant).sort().join(",");
		if (keys !== "dst,ip,src") return false;
		if (sameGrant(grant, swarmGrant)) return true;
		const ssh = grant.ip?.find((entry) => entry !== "tcp:4500");
		const port = Number(ssh?.match(/^tcp:(\d+)$/)?.[1]);
		return Number.isInteger(port) && sameGrant(grant, controlGrant(port));
	};

	const devices = async () =>
		(await api<{ devices?: TsDevice[] }>(`${tailnet}/devices`)).devices ?? [];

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
			return (await devices()).map((device) => ({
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
			}));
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
			const { data, headers } = await send<TsPolicy>(
				context,
				`/api/v2${tailnet}/acl`,
				{ auth: "bearer" },
			);
			const policy: TsPolicy = data ?? {};
			const tagOwners = { ...(policy.tagOwners ?? {}) };
			const existing = policy.grants ?? [];

			for (const tag of [tags.control, tags.server]) {
				if (tagOwners[tag]) {
					plan.keep.push(`tag ${tag}`);
					continue;
				}
				plan.create.push(`tag ${tag}`);
				// `[]` is shorthand for admins only.
				tagOwners[tag] = [];
			}

			const wanted = [
				controlGrant(context.settings.sshPort),
				...(context.settings.swarmOverMesh ? [swarmGrant] : []),
			];
			const grants = existing.filter((grant) => {
				if (!isDokployShaped(grant)) return true;
				if (wanted.some((want) => sameGrant(want, grant))) return true;
				plan.remove.push(describeGrant(grant));
				return false;
			});
			for (const want of wanted) {
				if (grants.some((grant) => sameGrant(grant, want))) {
					plan.keep.push(describeGrant(want));
					continue;
				}
				plan.create.push(describeGrant(want));
				grants.push(want);
			}

			if (plan.create.length === 0 && plan.remove.length === 0) return plan;

			// The API takes JSON or HuJSON, but only hands back the parsed policy
			// as JSON, so writing it back drops the comments in the file.
			const hujson = await api<string>(`${tailnet}/acl`, {
				headers: { accept: "application/hujson" },
				raw: true,
			});
			if (hasHujsonComments(hujson ?? "")) {
				plan.notes = [
					"The policy file is saved back as JSON, so its comments are removed",
				];
			}
			if (dryRun) return plan;

			const etag = headers.get("etag");
			try {
				await api(`${tailnet}/acl`, {
					method: "POST",
					headers: etag ? { "if-match": etag } : {},
					body: JSON.stringify({ ...policy, tagOwners, grants }),
				});
			} catch (error) {
				if (error instanceof MeshApiError && error.status === 412) {
					throw new MeshApiError(
						"The tailnet policy changed while Dokploy was updating it; try again",
						412,
					);
				}
				throw error;
			}
			return plan;
		},
	};
};
