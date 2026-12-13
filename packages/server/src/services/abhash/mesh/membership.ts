import { eq } from "drizzle-orm";
import { db } from "../../../db";
import { abhashServerMeta, server } from "../../../db/schema";
import { connectCandidates } from "../ssh/address";
import {
	currentCandidate,
	orderCandidates,
	type PathCandidate,
} from "../ssh/paths";
import { probeAddress } from "../ssh/pool";
import { membershipRange, providerRange } from "./ranges";
import { meshOrgSettings, serverMemberships } from "./service";

export type LeaveCheck = {
	/** False: leaving is refused, whatever the admin confirms. */
	allowed: boolean;
	/** Leaving is allowed only with an explicit confirmation. */
	needsConfirm: boolean;
	/** Why it is refused, or what the confirmation is about. */
	reason: string | null;
};

const ALLOWED: LeaveCheck = {
	allowed: true,
	needsConfirm: false,
	reason: null,
};

const refuse = (reason: string): LeaveCheck => ({
	allowed: false,
	needsConfirm: false,
	reason,
});

const pathName = (path: PathCandidate) =>
	path.network ?? `the public address ${path.address}`;

type Probe = typeof probeAddress;

/**
 * Whether a server may leave one network without cutting Dokploy off.
 *
 * With the multi-network switch off nothing changes from before: leaving
 * moves Dokploy to the public address, as it always did.
 *
 * With it on, leaving is refused when no path would be left, when the
 * server shares the Tailscale client with another network it stays in
 * (logging out would drop both), and when Dokploy connects over this
 * network right now and none of the remaining paths answers a real SSH
 * login. When one does, leaving needs an explicit confirmation.
 */
export const checkLeave = async (
	input: { organizationId: string; serverId: string; providerId: string },
	probe: Probe = probeAddress,
): Promise<LeaveCheck> => {
	const settings = await meshOrgSettings(input.organizationId);
	if (!settings.multiNetwork) return ALLOWED;

	const memberships = await serverMemberships(input.serverId);
	const target = memberships.find((row) => row.providerId === input.providerId);
	if (!target) return refuse("This server isn't in that network");

	const others = memberships.filter(
		(row) => row.providerId !== input.providerId,
	);
	const sharing = others.find(
		(row) =>
			row.provider.active &&
			row.meshIp &&
			row.provider.kind !== "netbird" &&
			target.provider.kind !== "netbird",
	);
	if (sharing) {
		return refuse(
			`${target.provider.name} and ${sharing.provider.name} share the Tailscale client on this server. Leaving would log it out of both.`,
		);
	}

	const row = await db.query.server.findFirst({
		where: eq(server.serverId, input.serverId),
		columns: { ipAddress: true, organizationId: true },
	});
	if (!row) return refuse("Server not found");
	const meta = await db.query.abhashServerMeta.findFirst({
		where: eq(abhashServerMeta.serverId, input.serverId),
		columns: { connectVia: true },
	});
	const connectVia = meta?.connectVia === "mesh" ? "mesh" : "public";
	// The leave job forgets the network first when the server stays on
	// another one, and otherwise comes back over the public address.
	const staying = others.some((entry) => entry.provider.active && entry.meshIp);

	const now = await connectCandidates({
		serverId: input.serverId,
		ipAddress: row.ipAddress,
		organizationId: input.organizationId,
	});
	const after = orderCandidates({
		ipAddress: row.ipAddress,
		connectVia: staying ? connectVia : "public",
		multiNetwork: true,
		publicFallback: settings.publicFallback,
		memberships: others.map((entry) => ({
			providerId: entry.providerId,
			name: entry.provider.name,
			kind: entry.provider.kind,
			meshIp: entry.meshIp,
			preferred: entry.provider.preferred,
			active: entry.provider.active,
			range:
				membershipRange(entry.provider, entry.meshIp) ??
				providerRange(entry.provider),
		})),
	}).filter((path) => path.providerId !== input.providerId);
	if (after.length === 0) {
		return refuse(
			`Dokploy would have no way left to reach this server. Join it to another network first${settings.publicFallback ? "" : ", or allow public fallback"}.`,
		);
	}

	const current = currentCandidate(input.serverId, now);
	if (current?.providerId !== input.providerId) return ALLOWED;

	// Dokploy is on this network right now: only leave when another path
	// really answers, so the leave can't cut the connection it runs on.
	const reasons: string[] = [];
	for (const path of after) {
		const result = await probe(input.serverId, path.address);
		if (result.ok) {
			return {
				allowed: true,
				needsConfirm: true,
				reason: `Dokploy connects to this server over ${target.provider.name} right now. After leaving it connects over ${pathName(path)}.`,
			};
		}
		reasons.push(`${pathName(path)}: ${result.reason}`);
	}
	return refuse(
		`Dokploy connects over ${target.provider.name}, and no other path answers right now (${reasons.join("; ")}). Leaving would cut it off.`,
	);
};
