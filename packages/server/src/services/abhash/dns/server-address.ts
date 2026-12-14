import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { abhashServerMeta, server } from "../../../db/schema";
import { getPublicIpWithFallback } from "../../../wss/utils";
import { getWebServerSettings } from "../../web-server-settings";
import { isEdgeForwarded } from "../edge/index";
import { meshRangesFor } from "../mesh/service";
import {
	ipFamily,
	isPublicAddress,
	PUBLIC_ADDRESS_SCRIPT,
	type PublicTarget,
	parsePublicAddressOutput,
	publicTarget,
} from "./public-address";

/** How long a detected address is trusted before the server is asked again. */
const RECHECK_MS = 24 * 60 * 60_000;
/** A DNS page waits this long for a first detection before it gives up. */
const FIRST_CHECK_WAIT_MS = 8_000;
const LOCAL_TTL_MS = 60 * 60_000;

const ranges = (organizationId: string | null | undefined) =>
	organizationId
		? meshRangesFor(organizationId).catch(() => [] as string[])
		: Promise.resolve([] as string[]);

const withTimeout = <T>(promise: Promise<T>, ms: number) =>
	Promise.race([
		promise,
		new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
	]).catch(() => null);

const metaOf = (serverId: string) =>
	db.query.abhashServerMeta.findFirst({
		where: eq(abhashServerMeta.serverId, serverId),
		columns: {
			publicIpv4: true,
			publicIpv6: true,
			publicIpSource: true,
			publicIpCheckedAt: true,
		},
	});

const serverRow = (serverId: string) =>
	db.query.server.findFirst({
		where: eq(server.serverId, serverId),
		columns: {
			serverId: true,
			name: true,
			ipAddress: true,
			organizationId: true,
		},
	});

const ensureMetaRow = (serverId: string, organizationId: string) =>
	db
		.insert(abhashServerMeta)
		.values({ serverId, organizationId })
		.onConflictDoNothing();

/**
 * Asks a server for its public addresses and stores them, unless a person
 * set them by hand. Returns what the server reported.
 */
export const detectServerPublicAddress = async (serverId: string) => {
	const row = await serverRow(serverId);
	if (!row) throw new Error("Server not found");
	await ensureMetaRow(serverId, row.organizationId);
	const meshRanges = await ranges(row.organizationId);
	const { execPooled } = await import("../ssh/pool");
	const checkedAt = new Date();
	let found: { ipv4: string | null; ipv6: string | null } = {
		ipv4: null,
		ipv6: null,
	};
	try {
		const result = await execPooled(serverId, PUBLIC_ADDRESS_SCRIPT, {
			timeoutMs: 20_000,
		});
		found = parsePublicAddressOutput(result.stdout, meshRanges);
	} finally {
		const meta = await metaOf(serverId);
		await db
			.update(abhashServerMeta)
			.set(
				meta?.publicIpSource === "manual" || (!found.ipv4 && !found.ipv6)
					? // Keep what is known; only note that we asked.
						{ publicIpCheckedAt: checkedAt }
					: {
							publicIpv4: found.ipv4,
							publicIpv6: found.ipv6,
							publicIpSource: "detected",
							publicIpCheckedAt: checkedAt,
						},
			)
			.where(eq(abhashServerMeta.serverId, serverId));
	}
	return found;
};

/** Detects again when the last check is a day old; never throws. */
export const refreshPublicAddressIfStale = async (serverId: string) => {
	try {
		const meta = await metaOf(serverId);
		if (meta?.publicIpSource === "manual") return;
		const checked = meta?.publicIpCheckedAt?.getTime() ?? 0;
		if (Date.now() - checked < RECHECK_MS) return;
		await detectServerPublicAddress(serverId);
	} catch {
		// The next facts round tries again tomorrow; checkedAt was written.
	}
};

/**
 * Sets a server's public addresses by hand. Both empty hands the job back to
 * detection, which runs again at the next facts round.
 */
export const setServerPublicAddress = async (
	serverId: string,
	organizationId: string,
	input: { ipv4?: string | null; ipv6?: string | null },
) => {
	const ipv4 = input.ipv4?.trim() || null;
	const ipv6 = input.ipv6?.trim() || null;
	const meshRanges = await ranges(organizationId);
	if (ipv4 && (ipFamily(ipv4) !== 4 || !isPublicAddress(ipv4, meshRanges))) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `${ipv4} isn't a public IPv4 address. Private and mesh addresses can't be reached from the internet.`,
		});
	}
	if (ipv6 && (ipFamily(ipv6) !== 6 || !isPublicAddress(ipv6, meshRanges))) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `${ipv6} isn't a public IPv6 address.`,
		});
	}
	await ensureMetaRow(serverId, organizationId);
	const manual = !!(ipv4 || ipv6);
	await db
		.update(abhashServerMeta)
		.set({
			publicIpv4: ipv4,
			publicIpv6: ipv6,
			publicIpSource: manual ? "manual" : null,
			publicIpCheckedAt: manual ? new Date() : null,
			updatedAt: new Date(),
		})
		.where(eq(abhashServerMeta.serverId, serverId));
};

export type ServerPublicAddress = PublicTarget & {
	/** The address a person set, if any. */
	manual: { ipv4: string | null; ipv6: string | null } | null;
	/** What the server last reported, if it was asked. */
	detected: { ipv4: string | null; ipv6: string | null } | null;
	checkedAt: Date | null;
};

/** A server's public addresses as its settings show them. */
export const serverPublicAddress = async (
	serverId: string,
	{ detectIfUnknown = true }: { detectIfUnknown?: boolean } = {},
): Promise<ServerPublicAddress> => {
	const row = await serverRow(serverId);
	if (!row) throw new Error("Server not found");
	let meta = await metaOf(serverId);
	const meshRanges = await ranges(row.organizationId);
	// Servers added before this existed have never been asked. Ask once,
	// briefly, so the first DNS page after an upgrade already knows.
	if (
		detectIfUnknown &&
		!meta?.publicIpCheckedAt &&
		meta?.publicIpSource !== "manual" &&
		!isPublicAddress(row.ipAddress, meshRanges)
	) {
		await withTimeout(detectServerPublicAddress(serverId), FIRST_CHECK_WAIT_MS);
		meta = await metaOf(serverId);
	}
	const stored = {
		ipv4: meta?.publicIpv4 ?? null,
		ipv6: meta?.publicIpv6 ?? null,
	};
	const manual = meta?.publicIpSource === "manual" ? stored : null;
	const detected = meta?.publicIpSource === "detected" ? stored : null;
	return {
		...publicTarget({
			registered: row.ipAddress,
			manual,
			detected,
			meshRanges,
		}),
		manual,
		detected,
		checkedAt: meta?.publicIpCheckedAt ?? null,
	};
};

let localCache: { value: Promise<string | null>; expiresAt: number } | null =
	null;

const localDetected = () => {
	if (localCache && localCache.expiresAt > Date.now()) return localCache.value;
	const value = withTimeout(
		getPublicIpWithFallback() as Promise<string | null>,
		7_000,
	);
	localCache = { value, expiresAt: Date.now() + LOCAL_TTL_MS };
	return value;
};

/**
 * The main Dokploy server's public address: the IP in its web server
 * settings when that one is public, else what it detects for itself.
 */
export const localPublicTarget = async (
	organizationId?: string | null,
): Promise<PublicTarget> => {
	const settings = await getWebServerSettings();
	const registered = settings?.serverIp ?? "";
	const meshRanges = await ranges(organizationId);
	if (isPublicAddress(registered, meshRanges)) {
		return publicTarget({ registered, meshRanges });
	}
	const found = (await localDetected())?.trim() ?? "";
	return publicTarget({
		registered,
		detected: {
			ipv4: ipFamily(found) === 4 ? found : null,
			ipv6: ipFamily(found) === 6 ? found : null,
		},
		meshRanges,
	});
};

export type DnsTarget = PublicTarget & {
	/** The server whose address it is; null for the main Dokploy server. */
	serverId: string | null;
	/** Edge-forwarded or local: the main server takes the traffic. */
	viaMain: boolean;
};

/**
 * Where public DNS for a service on `serverId` should point. Edge-forwarded
 * and local services are reached through the main server, every other one
 * through its own server's public address.
 */
export const dnsTargetFor = async (
	serverId: string | null | undefined,
	organizationId?: string | null,
): Promise<DnsTarget> => {
	if (!serverId || (await isEdgeForwarded(serverId))) {
		return {
			...(await localPublicTarget(organizationId)),
			serverId: null,
			viaMain: true,
		};
	}
	const address = await serverPublicAddress(serverId);
	return {
		ipv4: address.ipv4,
		ipv6: address.ipv6,
		source: address.source,
		privateAddress: address.privateAddress,
		serverId,
		viaMain: false,
	};
};

/** What to tell a person when no public IPv4 is known. */
export const unknownTargetMessage = (target: DnsTarget) => {
	const where = target.viaMain
		? "set it under Web server > Update server IP"
		: "set it in the server's settings";
	const why = target.privateAddress
		? ` ${target.privateAddress} is a private address that the internet can't reach.`
		: "";
	return `Public IP unknown: ${where}.${why}`;
};
