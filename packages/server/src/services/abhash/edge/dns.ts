import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { applications, compose, server } from "../../../db/schema";
import { type DnsZone, getDnsClient } from "../../../utils/dns";
import { findDnsProvidersByOrganizationId } from "../../dns-provider";
import { getWebServerSettings } from "../../web-server-settings";
import { isMeshAddress } from "./config";
import { isEdgeForwarded } from "./index";

type Provider = Awaited<
	ReturnType<typeof findDnsProvidersByOrganizationId>
>[number];

export type HostZone = {
	dnsProviderId: string;
	providerName: string;
	zoneId: string;
	zoneName: string;
};

const ZONES_TTL_MS = 60_000;
const zoneCache = new Map<string, { zones: DnsZone[]; expiresAt: number }>();

const zonesOf = async (provider: Provider) => {
	const hit = zoneCache.get(provider.dnsProviderId);
	if (hit && hit.expiresAt > Date.now()) return hit.zones;
	const zones = await getDnsClient(provider.config.providerType)
		.listZones(provider.config)
		.catch(() => [] as DnsZone[]);
	zoneCache.set(provider.dnsProviderId, {
		zones,
		expiresAt: Date.now() + ZONES_TTL_MS,
	});
	return zones;
};

const normalize = (name: string) =>
	name.trim().toLowerCase().replace(/\.$/, "");

/** The most specific stored zone that the host belongs to. */
export const pickZone = <Z extends { name: string }>(
	host: string,
	zones: Z[],
): Z | null => {
	const target = normalize(host);
	let best: Z | null = null;
	for (const zone of zones) {
		const name = normalize(zone.name);
		if (!name) continue;
		if (target !== name && !target.endsWith(`.${name}`)) continue;
		if (!best || name.length > normalize(best.name).length) best = zone;
	}
	return best;
};

export const findZoneForHost = async (
	organizationId: string,
	host: string,
): Promise<{ provider: Provider; zone: DnsZone } | null> => {
	if (!host || host.includes("*") || host.endsWith(".sslip.io")) return null;
	const providers = await findDnsProvidersByOrganizationId(organizationId);
	let found: { provider: Provider; zone: DnsZone } | null = null;
	for (const provider of providers) {
		const zone = pickZone(host, await zonesOf(provider));
		if (
			zone &&
			(!found ||
				normalize(zone.name).length > normalize(found.zone.name).length)
		) {
			found = { provider, zone };
		}
	}
	return found;
};

export const describeZone = (
	found: { provider: Provider; zone: DnsZone } | null,
): HostZone | null =>
	found && {
		dnsProviderId: found.provider.dnsProviderId,
		providerName: found.provider.name,
		zoneId: found.zone.id,
		zoneName: normalize(found.zone.name),
	};

/**
 * Edge-forwarded and local services are reached through the main server;
 * every other one through its own server.
 */
export const dnsTargetFor = async (serverId: string | null | undefined) => {
	if (!serverId || (await isEdgeForwarded(serverId))) {
		const settings = await getWebServerSettings();
		return settings?.serverIp || "";
	}
	const row = await db.query.server.findFirst({
		where: eq(server.serverId, serverId),
		columns: { ipAddress: true },
	});
	return row?.ipAddress ?? "";
};

const serviceServerId = async (target: {
	applicationId?: string | null;
	composeId?: string | null;
}) => {
	if (target.applicationId) {
		const row = await db.query.applications.findFirst({
			where: eq(applications.applicationId, target.applicationId),
			columns: { serverId: true },
		});
		return row?.serverId ?? null;
	}
	if (target.composeId) {
		const row = await db.query.compose.findFirst({
			where: eq(compose.composeId, target.composeId),
			columns: { serverId: true },
		});
		return row?.serverId ?? null;
	}
	return null;
};

export type DnsRecordResult =
	| { ok: true; zone: string; ip: string; changed: boolean }
	| { ok: false; warning: string };

/**
 * Points an A record for the domain's host at the server that receives its
 * traffic. Reports problems instead of throwing, because the domain itself
 * is already saved.
 */
export const ensureDomainDnsRecord = async (
	organizationId: string,
	domain: {
		host: string;
		applicationId?: string | null;
		composeId?: string | null;
	},
): Promise<DnsRecordResult> => {
	try {
		const host = normalize(domain.host);
		const found = await findZoneForHost(organizationId, host);
		if (!found) {
			return {
				ok: false,
				warning: `No DNS provider manages a zone for ${host}`,
			};
		}
		const zoneName = normalize(found.zone.name);
		const ip = await dnsTargetFor(await serviceServerId(domain));
		if (!ip) {
			return {
				ok: false,
				warning:
					"The DNS record was not created: the server has no IP address set",
			};
		}
		if (isMeshAddress(ip)) {
			return {
				ok: false,
				warning: `The DNS record was not created: ${ip} only works inside the mesh. Route this server's domains through the main server instead.`,
			};
		}
		const client = getDnsClient(found.provider.config.providerType);
		const config = found.provider.config;
		const existing = (await client.listRecords(config, found.zone.id)).filter(
			(record) => record.type === "A" && normalize(record.name) === host,
		);
		if (existing.some((record) => record.content.trim() === ip)) {
			return { ok: true, zone: zoneName, ip, changed: false };
		}
		const [current] = existing;
		if (current) {
			await client.updateRecord(config, found.zone.id, current.id, {
				type: "A",
				name: host,
				content: ip,
				ttl: current.ttl,
				proxied: current.proxied,
			});
		} else {
			await client.upsertRecord(config, {
				zoneId: found.zone.id,
				type: "A",
				name: host,
				content: ip,
			});
		}
		return { ok: true, zone: zoneName, ip, changed: true };
	} catch (error) {
		return {
			ok: false,
			warning: `The DNS record was not created: ${
				error instanceof Error ? error.message : "the provider refused it"
			}`,
		};
	}
};
