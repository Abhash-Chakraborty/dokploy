import { Resolver } from "node:dns/promises";
import { isMeshAddress } from "../edge/config";
import { dnsTargetFor, findZoneForHost, recordsOf } from "../edge/dns";
import { meshRangesFor } from "../mesh/service";
import {
	classifyHostRecords,
	cloudflareDnsUrl,
	type HostRecordState,
	isCloudflareNameserver,
	normalizeHost,
	relativeRecordName,
} from "./shared";

export type HostNameservers = {
	/** The name that answered: the apex of the host's zone. */
	zone: string;
	servers: string[];
	onCloudflare: boolean;
};

const NS_TTL_MS = 300_000;
const nsCache = new Map<
	string,
	{ value: Promise<HostNameservers | null>; expiresAt: number }
>();

const lookupNs = async (name: string) => {
	const resolver = new Resolver({ timeout: 2500, tries: 1 });
	try {
		return await resolver.resolveNs(name);
	} catch {
		return [];
	}
};

/**
 * The nameservers of the zone a host lives in, found by walking up from the
 * host until a name answers with NS records.
 */
export const detectNameservers = (
	host: string,
): Promise<HostNameservers | null> => {
	const name = normalizeHost(host);
	const hit = nsCache.get(name);
	if (hit && hit.expiresAt > Date.now()) return hit.value;
	const value = (async () => {
		const labels = name.split(".");
		for (let i = 0; i < labels.length - 1; i++) {
			const zone = labels.slice(i).join(".");
			const servers = await lookupNs(zone);
			if (servers.length > 0) {
				return {
					zone,
					servers: servers.map(normalizeHost).sort(),
					onCloudflare: servers.every(isCloudflareNameserver),
				};
			}
		}
		return null;
	})();
	nsCache.set(name, { value, expiresAt: Date.now() + NS_TTL_MS });
	return value;
};

export type HostDnsZone = {
	dnsProviderId: string;
	providerName: string;
	providerType: string;
	zoneId: string;
	zoneName: string;
	accountId: string | null;
	dashboardUrl: string | null;
};

export type HostDnsRecord = {
	state: HostRecordState;
	proxied: boolean | null;
	current: { type: string; content: string; proxied: boolean | null }[];
	wildcard: { name: string; content: string } | null;
};

export type HostDnsStatus = {
	host: string;
	target: string;
	targetIssue: "no-ip" | "mesh" | null;
	zone: HostDnsZone | null;
	record: HostDnsRecord | null;
	recordError: string | null;
	nameservers: HostNameservers | null;
	copy: { type: "A"; name: string; value: string };
};

const LOOKUP_HOST = /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z0-9-]{2,63}$/;

export const canLookupHost = (host: string) => {
	const name = normalizeHost(host);
	return (
		LOOKUP_HOST.test(name) &&
		!name.endsWith(".sslip.io") &&
		!name.endsWith(".traefik.me")
	);
};

/**
 * What a host needs in DNS to reach the server that serves it: the connected
 * zone it falls in, what its records say today and, when no connected zone
 * matches, whether its nameservers are Cloudflare's.
 * `withRecords` is off for people who may not read the provider's records.
 */
export const getHostDnsStatus = async (
	organizationId: string,
	host: string,
	serverId: string | null,
	{ withRecords }: { withRecords: boolean },
): Promise<HostDnsStatus | null> => {
	const name = normalizeHost(host);
	if (!canLookupHost(name)) return null;

	const target = await dnsTargetFor(serverId);
	const meshRanges = await meshRangesFor(organizationId).catch(() => []);
	const found = await findZoneForHost(organizationId, name);
	const zoneName = found ? normalizeHost(found.zone.name) : null;
	const isCloudflare = found?.provider.config.providerType === "cloudflare";

	let record: HostDnsRecord | null = null;
	let recordError: string | null = null;
	if (found && withRecords) {
		try {
			const report = classifyHostRecords(
				await recordsOf(found.provider, found.zone.id),
				name,
				target,
			);
			record = {
				state: report.state,
				proxied: report.proxied,
				current: report.current.map((r) => ({
					type: r.type,
					content: r.content,
					proxied: r.proxied ?? null,
				})),
				wildcard: report.wildcard && {
					name: normalizeHost(report.wildcard.name),
					content: report.wildcard.content,
				},
			};
		} catch (error) {
			recordError =
				error instanceof Error
					? error.message
					: "The records could not be read";
		}
	}

	const nameservers = found ? null : await detectNameservers(name);
	return {
		host: name,
		target,
		targetIssue: !target
			? "no-ip"
			: isMeshAddress(target, meshRanges)
				? "mesh"
				: null,
		zone: found && {
			dnsProviderId: found.provider.dnsProviderId,
			providerName: found.provider.name,
			providerType: found.provider.config.providerType,
			zoneId: found.zone.id,
			zoneName: zoneName as string,
			accountId: found.zone.accountId ?? null,
			dashboardUrl: isCloudflare
				? cloudflareDnsUrl(found.zone.accountId, zoneName)
				: null,
		},
		record,
		recordError,
		nameservers,
		copy: {
			type: "A",
			name: relativeRecordName(name, zoneName ?? nameservers?.zone ?? null),
			value: target,
		},
	};
};
