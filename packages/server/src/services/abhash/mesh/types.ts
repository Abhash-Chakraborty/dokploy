import type { MeshKind, MeshSettings } from "../../../db/schema";

export type MeshPeer = {
	id: string;
	name: string;
	ip: string;
	hostname?: string;
	connected: boolean;
	lastSeen?: string;
	version?: string;
	os?: string;
};

export type EnrollmentKey = {
	key: string;
	expiresAt?: string;
};

export type PolicyPlan = {
	/** What Dokploy would create or change, for the diff shown before apply. */
	create: string[];
	keep: string[];
	/** Rules Dokploy manages but that no longer belong. */
	remove: string[];
	/** Side effects worth reading before applying, e.g. a reformatted file. */
	notes?: string[];
};

/** A device with everything the Network page shows about it. */
export type MeshDevice = MeshPeer & {
	/** NetBird groups; empty for the Tailscale family. */
	groups: { id: string; name: string }[];
	/** Tailscale and Headscale tags; empty for NetBird. */
	tags: string[];
	/** Waiting for an admin to approve or authorize it. */
	pending: boolean;
	/** Null when the provider does not say. */
	expiryDisabled: boolean | null;
	expiresAt?: string;
	user?: string;
};

export type MeshGroup = {
	id: string;
	name: string;
	members: { id: string; name: string }[];
	/** Read from the policy file rather than the API (tags). */
	fromPolicy?: boolean;
	/** Set by an identity provider or integration, so Dokploy can't edit it. */
	readOnly?: boolean;
};

export type MeshRule = {
	id: string;
	name: string;
	enabled: boolean;
	sources: string[];
	destinations: string[];
	/** "tcp:22", "udp:7946", "*" … */
	ports: string[];
	action: string;
	/** Where the rule sits in the policy file, for the Tailscale family. */
	lines?: { from: number; to: number };
	postureChecks?: string[];
};

export type MeshRoute = {
	id: string;
	network: string;
	description?: string;
	enabled: boolean;
	/** Device advertising it, when it is per device. */
	deviceId?: string;
	deviceName?: string;
	exitNode: boolean;
	/** Advertised by the device but not approved yet. */
	pending: boolean;
	groups?: string[];
};

/** A backend a published service forwards to. */
export type MeshProxyTarget = {
	/** NetBird's target kind: peer, host, domain, subnet or cluster. */
	type: string;
	/** IP or name the proxy dials; for a peer target, the peer's mesh IP. */
	host: string | null;
	port: number;
	protocol: string;
	path: string | null;
	enabled: boolean;
	/** Device name, for a peer target. */
	peerName?: string;
};

/** A service the mesh's reverse proxy publishes on a domain. */
export type MeshProxy = {
	id: string;
	domain: string;
	enabled: boolean;
	/** Only reachable from inside the mesh. */
	private: boolean;
	/** Visitors sign in (SSO, password, PIN or a header) before the page. */
	gated: boolean;
	status: string | null;
	targets: MeshProxyTarget[];
};

export type MeshNameserverGroup = {
	id: string;
	name: string;
	servers: string[];
	domains: string[];
	enabled: boolean;
	groups?: string[];
};

export type MeshDns = {
	nameservers: MeshNameserverGroup[];
	searchDomains: string[];
	magicDns?: boolean;
	/** Why it can't be read or changed here, when it can't. */
	note?: string;
};

export type MeshKey = {
	id: string;
	name: string;
	reusable: boolean;
	ephemeral?: boolean;
	valid: boolean;
	revoked?: boolean;
	expiresAt?: string;
	usedTimes?: number;
	/** NetBird group names or Tailscale tags new devices get. */
	assigns: string[];
	createdAt?: string;
};

export type NewMeshKey = {
	name: string;
	reusable: boolean;
	expiresInSeconds: number;
	/** NetBird group ids or Tailscale/Headscale tags. */
	assigns: string[];
};

export type MeshPosture = {
	id: string;
	name: string;
	description?: string;
	checks: Record<string, unknown>;
	/** Policies that use it. */
	usedBy?: string[];
};

export type PolicyFormat = "hujson" | "network-json";

export type PolicyDocument = {
	format: PolicyFormat;
	content: string;
	/** ETag, update time or content hash: apply refuses if it moved. */
	version: string;
	/** Why it can only be read here, when it can't be written. */
	readOnly?: string;
};

export const MESH_CAPABILITIES = [
	"devices",
	"rename",
	"approve",
	"expiry",
	"setGroups",
	"setTags",
	"groups",
	"editGroups",
	"rules",
	"toggleRules",
	"routes",
	"toggleRoutes",
	"dns",
	"keys",
	"postures",
	"policy",
] as const;

export type MeshCapability = (typeof MESH_CAPABILITIES)[number];

export type Capabilities = Record<MeshCapability, boolean>;

/** A call the provider's API (or this version of it) doesn't have. */
export class MeshNotOffered extends Error {
	constructor(what: string) {
		super(`${what} is not offered by this provider or version`);
		this.name = "MeshNotOffered";
	}
}

/** Turns a 404/405 from the provider into "not offered". */
export const offered = async <T>(what: string, run: () => Promise<T>) => {
	try {
		return await run();
	} catch (error) {
		if (
			error instanceof MeshApiError &&
			(error.status === 404 || error.status === 405 || error.status === 501)
		) {
			throw new MeshNotOffered(what);
		}
		throw error;
	}
};

export interface MeshProvider {
	kind: MeshKind;
	/** Reachability plus a human-readable version, for the settings page. */
	test(): Promise<{ ok: boolean; detail: string }>;
	listPeers(): Promise<MeshPeer[]>;
	/** A single-use key that puts a server straight into Dokploy's groups. */
	createEnrollmentKey(name: string): Promise<EnrollmentKey>;
	/** What to run on the server to join, for the given OS family. */
	joinCommand(key: string, hostname: string): string;
	leaveCommand(): string;
	removePeer(peerId: string): Promise<void>;
	/** Idempotent: creates only the `dokploy-*` objects, touches nothing else. */
	ensurePolicy(dryRun: boolean): Promise<PolicyPlan>;
	/** What this provider can do through its API; the page hides the rest. */
	capabilities(): Capabilities;
	/** Puts Dokploy's own peer into the control group or tag. */
	ensureControlPeer?(peerId: string): Promise<boolean>;
	listDevices?(): Promise<MeshDevice[]>;
	renameDevice?(id: string, name: string): Promise<void>;
	approveDevice?(id: string): Promise<void>;
	setKeyExpiry?(id: string, disabled: boolean): Promise<void>;
	setDeviceGroups?(id: string, groupIds: string[]): Promise<void>;
	setDeviceTags?(id: string, tags: string[]): Promise<void>;
	listGroups?(): Promise<MeshGroup[]>;
	createGroup?(name: string): Promise<MeshGroup>;
	renameGroup?(id: string, name: string): Promise<void>;
	setGroupMembers?(id: string, peerIds: string[]): Promise<void>;
	deleteGroup?(id: string): Promise<void>;
	listRules?(): Promise<MeshRule[]>;
	setRuleEnabled?(id: string, enabled: boolean): Promise<void>;
	listRoutes?(): Promise<MeshRoute[]>;
	/** Services the provider's reverse proxy publishes on domains. */
	listProxies?(): Promise<MeshProxy[]>;
	setRouteEnabled?(route: MeshRoute, enabled: boolean): Promise<void>;
	getDns?(): Promise<MeshDns>;
	listKeys?(): Promise<MeshKey[]>;
	createKey?(input: NewMeshKey): Promise<EnrollmentKey & { id?: string }>;
	revokeKey?(id: string): Promise<void>;
	listPostures?(): Promise<MeshPosture[]>;
	createPosture?(input: {
		name: string;
		description?: string;
		checks: Record<string, unknown>;
	}): Promise<MeshPosture>;
	attachPosture?(postureId: string, ruleId: string): Promise<void>;
	readPolicy?(): Promise<PolicyDocument>;
	/** Provider-side check; resolves with problems, empty when fine. */
	validatePolicy?(content: string): Promise<string[]>;
	/** API calls an apply would make, when the document isn't the provider's own. */
	planPolicy?(
		content: string,
	): Promise<{ changes: string[]; problems: string[] }>;
	/** Writes the document, refusing if the provider's version moved. */
	writePolicy?(content: string, version: string): Promise<{ version: string }>;
}

export type ProviderContext = {
	baseUrl: string;
	token: string;
	settings: MeshSettings;
};

export const trimUrl = (url: string) => url.trim().replace(/\/+$/, "");

export class MeshApiError extends Error {
	constructor(
		message: string,
		public readonly status?: number,
	) {
		super(message);
		this.name = "MeshApiError";
	}
}

type RequestOptions = RequestInit & {
	auth: "token" | "bearer";
	/** Return the body as text instead of parsing it as JSON. */
	raw?: boolean;
};

const reasonOf = (text: string) => {
	try {
		const body = JSON.parse(text) as { message?: unknown; error?: unknown };
		const reason = body.message ?? body.error;
		if (typeof reason === "string" && reason) return reason.slice(0, 400);
	} catch {}
	return text.slice(0, 200);
};

/** Like `request`, but also returns the response headers (ETags). */
export const send = async <T>(
	context: ProviderContext,
	path: string,
	init: RequestOptions,
): Promise<{ data: T; headers: Headers }> => {
	const { auth, raw, ...rest } = init;
	const response = await fetch(`${trimUrl(context.baseUrl)}${path}`, {
		...rest,
		headers: {
			accept: "application/json",
			"content-type": "application/json",
			authorization:
				auth === "token" ? `Token ${context.token}` : `Bearer ${context.token}`,
			...(rest.headers ?? {}),
		},
		signal: AbortSignal.timeout(20_000),
	});
	const text = await response.text();
	if (!response.ok) {
		throw new MeshApiError(
			`The network server refused ${init.method ?? "GET"} ${path} (${response.status}): ${reasonOf(text)}`,
			response.status,
		);
	}
	return {
		data: (raw ? text : text ? JSON.parse(text) : null) as T,
		headers: response.headers,
	};
};

export const request = async <T>(
	context: ProviderContext,
	path: string,
	init: RequestOptions,
): Promise<T> => (await send<T>(context, path, init)).data;
