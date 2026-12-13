import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { applications, compose, server } from "../../../db/schema";
import { type DnsRecord, type DnsZone, getDnsClient } from "../../../utils/dns";
import { findDnsProvidersByOrganizationId } from "../../dns-provider";
import { getWebServerSettings } from "../../web-server-settings";
import { classifyHostRecords, normalizeHost } from "../dns/shared";
import { meshRangesFor } from "../mesh/service";
import { isMeshAddress } from "./config";
import { isEdgeForwarded } from "./index";

export type Provider = Awaited<
	ReturnType<typeof findDnsProvidersByOrganizationId>
>[number];

const ZONES_TTL_MS = 180_000;
const RECORDS_TTL_MS = 30_000;
const zoneCache = new Map<string, { zones: DnsZone[]; expiresAt: number }>();
const recordCache = new Map<
	string,
	{ records: Promise<DnsRecord[]>; expiresAt: number }
>();

/**
 * A zone's records, shared for a short while so a page of domain rows in the
 * same zone costs one listing.
 */
export const recordsOf = (provider: Provider, zoneId: string) => {
	const key = `${provider.dnsProviderId}:${zoneId}`;
	const hit = recordCache.get(key);
	if (hit && hit.expiresAt > Date.now()) return hit.records;
	const records = getDnsClient(provider.config.providerType).listRecords(
		provider.config,
		zoneId,
	);
	recordCache.set(key, { records, expiresAt: Date.now() + RECORDS_TTL_MS });
	records.catch(() => recordCache.delete(key));
	return records;
};

export const forgetZoneRecords = (dnsProviderId: string, zoneId: string) => {
	recordCache.delete(`${dnsProviderId}:${zoneId}`);
};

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

const normalize = normalizeHost;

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

export const serviceServerId = async (target: {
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

export type DnsRecordOptions = {
	/** Cloudflare's orange cloud for a new record, or the new value for an existing one. */
	proxied?: boolean;
	/** Replace records at the host that point somewhere else. */
	overwrite?: boolean;
};

/**
 * Points an A record for the domain's host at the server that receives its
 * traffic. Records that point elsewhere are only replaced with `overwrite`.
 * Reports problems instead of throwing, because the domain itself is
 * already saved.
 */
export const ensureDomainDnsRecord = async (
	organizationId: string,
	domain: {
		host: string;
		applicationId?: string | null;
		composeId?: string | null;
	},
	options: DnsRecordOptions = {},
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
		if (
			isMeshAddress(ip, await meshRangesFor(organizationId).catch(() => []))
		) {
			return {
				ok: false,
				warning: `The DNS record was not created: ${ip} only works inside the mesh. Route this server's domains through the main server instead.`,
			};
		}
		const { provider, zone } = found;
		const client = getDnsClient(provider.config.providerType);
		const config = provider.config;
		forgetZoneRecords(provider.dnsProviderId, zone.id);
		const report = classifyHostRecords(
			await recordsOf(provider, zone.id),
			host,
			ip,
		);
		const proxied = options.proxied;
		const done = (changed: boolean): DnsRecordResult => {
			if (changed) forgetZoneRecords(provider.dnsProviderId, zone.id);
			return { ok: true, zone: zoneName, ip, changed };
		};

		if (report.state === "wildcard") return done(false);

		if (report.state === "matches" && report.match) {
			const match = report.match;
			if (
				proxied === undefined ||
				match.proxied === undefined ||
				match.proxied === proxied ||
				!options.overwrite
			) {
				return done(false);
			}
			await client.updateRecord(config, zone.id, match.id, {
				type: "A",
				name: host,
				content: ip,
				ttl: match.ttl,
				proxied,
			});
			return done(true);
		}

		if (report.state === "elsewhere") {
			if (!options.overwrite) {
				const where = report.current
					.map((record) => `${record.type} ${record.content}`)
					.join(", ");
				return {
					ok: false,
					warning: `The DNS record was not changed: ${host} already points at ${where}. Overwrite it to point it at ${ip}.`,
				};
			}
			const keep =
				report.match ?? report.current.find((record) => record.type === "A");
			for (const record of report.current) {
				if (record === keep) continue;
				await client.deleteRecord(config, zone.id, record.id);
			}
			if (keep) {
				await client.updateRecord(config, zone.id, keep.id, {
					type: "A",
					name: host,
					content: ip,
					ttl: keep.ttl,
					proxied: proxied ?? keep.proxied,
				});
				return done(true);
			}
		}

		await client.upsertRecord(config, {
			zoneId: zone.id,
			type: "A",
			name: host,
			content: ip,
			...(proxied !== undefined && { proxied }),
		});
		return done(true);
	} catch (error) {
		return {
			ok: false,
			warning: `The DNS record was not created: ${
				error instanceof Error ? error.message : "the provider refused it"
			}`,
		};
	}
};
