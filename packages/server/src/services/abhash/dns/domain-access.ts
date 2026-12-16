import { eq, sql } from "drizzle-orm";
import { db } from "../../../db";
import { domains, server } from "../../../db/schema";
import {
	checkServicePermissionAndAccess,
	hasPermission,
	type PermissionCtx,
} from "../../permission";
import { localPublicTarget, serverPublicAddress } from "./server-address";
import { normalizeHost } from "./shared";

export type DnsAccess = {
	read: boolean;
	create: boolean;
	update: boolean;
	delete: boolean;
	/**
	 * Whether creating or changing comes only from the service's domain rights.
	 * Such a member may not replace a record that points somewhere outside the
	 * organization's servers.
	 */
	serviceOnly: boolean;
	/** May connect providers and manage any record. */
	connect: boolean;
};

const passes = (check: Promise<unknown>) =>
	check.then(
		() => true,
		() => false,
	);

/** Rights over every record the organization's DNS providers hold. */
export const providerDnsAccess = async (ctx: PermissionCtx) => {
	const [read, create, update, remove] = await Promise.all([
		hasPermission(ctx, { dnsProvider: ["read"] }),
		hasPermission(ctx, { dnsProvider: ["create"] }),
		hasPermission(ctx, { dnsProvider: ["update"] }),
		hasPermission(ctx, { dnsProvider: ["delete"] }),
	]);
	return { read: read || create || update || remove, create, update, remove };
};

/**
 * DNS rights for the record of one of a service's domains. The provider
 * rights reach every record; without them, whoever may add and edit the
 * service's domains may also create, point and remove the record for those
 * hosts, and nothing else in the zone.
 */
export const dnsAccessFor = async (
	ctx: PermissionCtx,
	serviceId: string | null | undefined,
): Promise<DnsAccess> => {
	const provider = await providerDnsAccess(ctx);
	if (!serviceId) {
		return {
			read: provider.read,
			create: provider.create,
			update: provider.update,
			delete: provider.remove,
			serviceOnly: false,
			connect: provider.create,
		};
	}
	const [read, write, remove] = await Promise.all([
		passes(
			checkServicePermissionAndAccess(ctx, serviceId, { domain: ["read"] }),
		),
		passes(
			checkServicePermissionAndAccess(ctx, serviceId, { domain: ["create"] }),
		),
		passes(
			checkServicePermissionAndAccess(ctx, serviceId, { domain: ["delete"] }),
		),
	]);
	return {
		read: provider.read || read,
		create: provider.create || write,
		update: provider.update || write,
		delete: provider.remove || remove,
		serviceOnly: !provider.update && write,
		connect: provider.create,
	};
};

/** Every address the organization's servers, and the main server, answer on. */
const organizationAddresses = async (organizationId: string) => {
	const rows = await db.query.server.findMany({
		where: eq(server.organizationId, organizationId),
		columns: { serverId: true, ipAddress: true },
	});
	const targets = await Promise.all([
		localPublicTarget(organizationId).catch(() => null),
		...rows.map((row) =>
			serverPublicAddress(row.serverId, { detectIfUnknown: false }).catch(
				() => null,
			),
		),
	]);
	return new Set(
		[
			...rows.map((row) => row.ipAddress),
			...targets.flatMap((t) => [t?.ipv4, t?.ipv6]),
		]
			.filter((ip): ip is string => !!ip)
			.map((ip) => ip.trim()),
	);
};

/**
 * Whether a member with only the service's domain rights may replace the
 * records at `host`: no other service has a domain on that host, and each
 * record points at one of the organization's own servers (as after moving the
 * service). A record pointing anywhere else may be someone's site outside
 * Dokploy, and stays for whoever manages DNS.
 */
export const mayReplaceAsService = async (
	organizationId: string,
	host: string,
	serviceId: string,
	current: { type: string; content: string }[],
): Promise<boolean> => {
	const name = normalizeHost(host);
	const sameHost = await db.query.domains.findMany({
		where: eq(sql`lower(${domains.host})`, name),
		columns: { applicationId: true, composeId: true },
	});
	const claimedElsewhere = sameHost.some(
		(d) => (d.applicationId ?? d.composeId) !== serviceId,
	);
	if (claimedElsewhere) return false;
	const known = await organizationAddresses(organizationId);
	return current.every(
		(record) =>
			(record.type === "A" || record.type === "AAAA") &&
			known.has(record.content.trim()),
	);
};
