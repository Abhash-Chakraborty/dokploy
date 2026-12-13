// Pure helpers shared by the server and the browser: no database, no network.

export const CLOUDFLARE_TOKEN_PERMISSIONS = [
	{ key: "zone", type: "read" },
	{ key: "dns", type: "edit" },
] as const;

/**
 * Cloudflare's "create token" form with the permissions already picked.
 * Format from developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template:
 * permissionGroupKeys is a URL-encoded JSON array of { key, type }, and
 * accountId/zoneId are required ("*" and "all" mean every account and zone).
 */
export const cloudflareTokenUrl = (name = "Dokploy") => {
	const params = new URLSearchParams({
		permissionGroupKeys: JSON.stringify(CLOUDFLARE_TOKEN_PERMISSIONS),
		accountId: "*",
		zoneId: "all",
		name,
	});
	return `https://dash.cloudflare.com/profile/api-tokens?${params.toString().replace(/\+/g, "%20")}`;
};

export const cloudflareDnsUrl = (
	accountId: string | null | undefined,
	zoneName: string | null | undefined,
) =>
	accountId && zoneName
		? `https://dash.cloudflare.com/${encodeURIComponent(accountId)}/${encodeURIComponent(zoneName)}/dns/records`
		: "https://dash.cloudflare.com/";

export const normalizeHost = (name: string) =>
	name.trim().toLowerCase().replace(/\.$/, "");

/** The record name relative to its zone, as dashboards ask for it ("@" for the apex). */
export const relativeRecordName = (host: string, zoneName: string | null) => {
	const target = normalizeHost(host);
	const zone = zoneName ? normalizeHost(zoneName) : "";
	if (!zone) return target;
	if (target === zone) return "@";
	return target.endsWith(`.${zone}`)
		? target.slice(0, -(zone.length + 1))
		: target;
};

export const isCloudflareNameserver = (server: string) =>
	normalizeHost(server).endsWith(".ns.cloudflare.com");

export type HostRecordState = "missing" | "matches" | "elsewhere" | "wildcard";

export type HostRecord = {
	id: string;
	type: string;
	name: string;
	content: string;
	ttl: number;
	proxied?: boolean;
};

export type HostRecordReport = {
	state: HostRecordState;
	/** Records at the host that route traffic: A, AAAA and CNAME. */
	current: HostRecord[];
	/** The A record that already points at the target, if any. */
	match: HostRecord | null;
	/** The closest wildcard that covers the host, if any. */
	wildcard: HostRecord | null;
	proxied: boolean | null;
};

const ROUTING_TYPES = new Set(["A", "AAAA", "CNAME"]);

const wildcardsFor = (host: string) => {
	const labels = host.split(".");
	const names: string[] = [];
	for (let i = 1; i < labels.length - 1; i++) {
		names.push(`*.${labels.slice(i).join(".")}`);
	}
	return names;
};

/**
 * Where a host's traffic goes according to its zone's records. An explicit
 * record wins over a wildcard, and the closest wildcard wins over a wider one,
 * as in DNS itself.
 */
export const classifyHostRecords = (
	records: HostRecord[],
	host: string,
	target: string,
): HostRecordReport => {
	const name = normalizeHost(host);
	const routing = records.filter((record) => ROUTING_TYPES.has(record.type));
	const current = routing.filter(
		(record) => normalizeHost(record.name) === name,
	);
	const pointsAtTarget = (record: HostRecord) =>
		record.type === "A" && !!target && record.content.trim() === target;

	if (current.length > 0) {
		const match = current.find(pointsAtTarget) ?? null;
		const others = current.filter(
			(record) => record !== match && record.type !== "AAAA",
		);
		const state = match && others.length === 0 ? "matches" : "elsewhere";
		return {
			state,
			current,
			match,
			wildcard: null,
			proxied: (match ?? current[0])?.proxied ?? null,
		};
	}

	for (const wildcardName of wildcardsFor(name)) {
		const covering = routing.filter(
			(record) => normalizeHost(record.name) === wildcardName,
		);
		if (covering.length === 0) continue;
		const match = covering.find(pointsAtTarget) ?? null;
		const wildcard = match ?? covering[0] ?? null;
		return {
			state: match ? "wildcard" : "missing",
			current: [],
			match,
			wildcard,
			proxied: wildcard?.proxied ?? null,
		};
	}

	return {
		state: "missing",
		current: [],
		match: null,
		wildcard: null,
		proxied: null,
	};
};
