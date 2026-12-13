import { isIP } from "node:net";
import type { MeshKind, MeshSettings } from "../../../db/schema";
import { CGNAT_RANGE, cidrContains, isCidr } from "../firewall/cidr";

/**
 * Address space a mesh may hand out. A range a provider reports outside of
 * this is refused: a compromised or misconfigured provider API must not be
 * able to widen "from the secure network" firewall rules to the internet.
 */
export const MESH_ADDRESS_SPACES = [
	"10.0.0.0/8",
	"172.16.0.0/12",
	"192.168.0.0/16",
	CGNAT_RANGE,
] as const;

/** The narrowest range accepted; NetBird's own minimum is /28. */
export const MESH_MIN_PREFIX = 28;

const ipv4ToInt = (address: string) =>
	address.split(".").reduce((total, octet) => total * 256 + Number(octet), 0);

const intToIpv4 = (value: number) =>
	[24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");

/**
 * A provider's range, normalised to its network address, or null when it
 * isn't an IPv4 CIDR of /28 or wider inside private or CGNAT space.
 */
export const validateMeshRange = (
	value: string | null | undefined,
): string | null => {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(trimmed) || !isCidr(trimmed)) {
		return null;
	}
	const [address, prefixText] = trimmed.split("/") as [string, string];
	if (isIP(address) !== 4) return null;
	const prefix = Number(prefixText);
	if (prefix > MESH_MIN_PREFIX) return null;
	const size = 2 ** (32 - prefix);
	const network = `${intToIpv4(Math.floor(ipv4ToInt(address) / size) * size)}/${prefix}`;
	return MESH_ADDRESS_SPACES.some((space) => cidrContains(space, network))
		? network
		: null;
};

/**
 * The range "from the mesh" rules allow when only an address is known. A
 * tailnet's addresses are spread over the whole CGNAT range, so a server's
 * own /16 would shut out most of its peers. Other meshes keep the /16.
 */
export const rangeFromIp = (ip: string | null | undefined) => {
	if (!ip || isIP(ip) !== 4) return null;
	if (cidrContains(CGNAT_RANGE, ip)) return CGNAT_RANGE;
	const [a, b] = ip.split(".");
	return validateMeshRange(`${a}.${b}.0.0/16`);
};

/**
 * The range a network hands out. Tailscale always uses CGNAT. Headscale and
 * NetBird use the range stored in their settings (Headscale's set by hand,
 * NetBird's read from its API during sync), then the /16 of a known peer,
 * then CGNAT, which is every provider's default.
 */
export const providerRange = (
	provider: { kind: MeshKind; settings: Partial<MeshSettings> | null },
	peerIps: (string | null | undefined)[] = [],
): string => {
	if (provider.kind === "tailscale") return CGNAT_RANGE;
	const configured = validateMeshRange(provider.settings?.networkRange);
	if (configured) return configured;
	for (const ip of peerIps) {
		const range = rangeFromIp(ip);
		if (range) return range;
	}
	return CGNAT_RANGE;
};

/**
 * The range a server's membership stands for in firewall rules: the
 * network's range when it holds the server's address, otherwise what the
 * address alone suggests (what Dokploy always did).
 */
export const membershipRange = (
	provider: { kind: MeshKind; settings: Partial<MeshSettings> | null },
	meshIp: string | null | undefined,
): string | null => {
	if (!meshIp) return null;
	const range = providerRange(provider);
	if (isIP(meshIp) === 4 && cidrContains(range, meshIp)) return range;
	return rangeFromIp(meshIp) ?? CGNAT_RANGE;
};

/** Whether an address falls inside any of the ranges. */
export const inRanges = (ranges: readonly string[], ip: string) =>
	isIP(ip.trim()) === 4 &&
	ranges.some((range) => cidrContains(range, ip.trim()));

/** A peer address worth caching: IPv4, inside the network's range. */
export const validPeerIp = (ip: string | null | undefined, range: string) =>
	ip && isIP(ip) === 4 && cidrContains(range, ip) ? ip : null;
