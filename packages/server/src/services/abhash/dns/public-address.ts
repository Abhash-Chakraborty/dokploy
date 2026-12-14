// Pure helpers shared by the server and the browser: no database, no network.
//
// A server joined over a mesh is registered with its mesh address, which the
// internet can't reach. Public DNS has to point at the server's public
// address instead, so every DNS hint goes through `publicTarget`.

const parseIpv4 = (value: string): number[] | null => {
	const parts = value.split(".");
	if (parts.length !== 4) return null;
	const octets: number[] = [];
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		const octet = Number(part);
		if (octet > 255) return null;
		octets.push(octet);
	}
	return octets;
};

/** The eight 16-bit groups of an IPv6 address, or null if it isn't one. */
const parseIpv6 = (value: string): number[] | null => {
	let text = value.toLowerCase();
	const zone = text.indexOf("%");
	if (zone >= 0) text = text.slice(0, zone);
	if (!text.includes(":")) return null;
	let tail: number[] = [];
	const lastColon = text.lastIndexOf(":");
	const last = text.slice(lastColon + 1);
	if (last.includes(".")) {
		const v4 = parseIpv4(last);
		if (!v4) return null;
		tail = [
			((v4[0] as number) << 8) | (v4[1] as number),
			((v4[2] as number) << 8) | (v4[3] as number),
		];
		text = `${text.slice(0, lastColon + 1)}0:0`;
	}
	const halves = text.split("::");
	if (halves.length > 2) return null;
	const group = (part: string) => (part === "" ? [] : part.split(":"));
	const head = group(halves[0] ?? "");
	const rest = halves.length === 2 ? group(halves[1] ?? "") : [];
	const missing = 8 - head.length - rest.length;
	if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
	const groups = [...head, ...Array(Math.max(missing, 0)).fill("0"), ...rest];
	const numbers: number[] = [];
	for (const g of groups) {
		if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
		numbers.push(Number.parseInt(g, 16));
	}
	if (tail.length) numbers.splice(6, 2, ...tail);
	return numbers;
};

export const ipFamily = (value: string | null | undefined): 4 | 6 | 0 => {
	const text = (value ?? "").trim();
	if (parseIpv4(text)) return 4;
	if (parseIpv6(text)) return 6;
	return 0;
};

const v4Number = (octets: number[]) =>
	octets.reduce((total, octet) => total * 256 + octet, 0);

const inV4Range = (ip: number, range: string) => {
	const [base, prefixText] = range.split("/");
	const start = parseIpv4(base ?? "");
	const prefix = Number(prefixText ?? 32);
	if (!start || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
		return false;
	}
	const size = 2 ** (32 - prefix);
	return Math.floor(v4Number(start) / size) === Math.floor(ip / size);
};

/** IPv4 ranges the internet can't route to a server. */
const PRIVATE_V4 = [
	"0.0.0.0/8",
	"10.0.0.0/8",
	// Carrier-grade NAT; Tailscale and Headscale hand out addresses here.
	"100.64.0.0/10",
	"127.0.0.0/8",
	"169.254.0.0/16",
	"172.16.0.0/12",
	"192.0.0.0/24",
	"192.168.0.0/16",
	"198.18.0.0/15",
	"224.0.0.0/4",
	"240.0.0.0/4",
];

const isPrivateV6 = (groups: number[]): boolean => {
	const first = groups[0] as number;
	if (groups.every((g) => g === 0)) return true; // ::
	if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true; // ::1
	if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7, unique local
	if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10, link local
	if ((first & 0xff00) === 0xff00) return true; // ff00::/8, multicast
	// ::ffff:a.b.c.d carries an IPv4 address; judge that one.
	if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
		const high = groups[6] as number;
		const low = groups[7] as number;
		return isPrivateAddress(
			`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`,
		);
	}
	return false;
};

/**
 * Whether the internet can't reach an address: private, CGNAT (which covers
 * Tailscale), loopback, link-local and the like, plus any extra ranges the
 * caller knows are mesh ranges (NetBird's 10.88.0.0/16, for one). Anything
 * that isn't an IP address counts as not public either.
 */
export const isPrivateAddress = (
	value: string | null | undefined,
	extraRanges: readonly string[] = [],
): boolean => {
	const text = (value ?? "").trim();
	const v4 = parseIpv4(text);
	if (v4) {
		const ip = v4Number(v4);
		return [...PRIVATE_V4, ...extraRanges].some((range) =>
			inV4Range(ip, range),
		);
	}
	const v6 = parseIpv6(text);
	if (v6) return isPrivateV6(v6);
	return true;
};

export const isPublicAddress = (
	value: string | null | undefined,
	extraRanges: readonly string[] = [],
) => ipFamily(value) !== 0 && !isPrivateAddress(value, extraRanges);

export type PublicAddressSource = "manual" | "registered" | "detected";

export type PublicTarget = {
	/** What an A record should hold, or null when no public IPv4 is known. */
	ipv4: string | null;
	/** What an AAAA record could hold, if the server has public IPv6. */
	ipv6: string | null;
	/** Where `ipv4` came from. */
	source: PublicAddressSource | null;
	/** The registered address when it is one the internet can't reach. */
	privateAddress: string | null;
};

export type PublicTargetInput = {
	/** The address Dokploy has on record: a server's ipAddress, or the web server IP. */
	registered: string | null | undefined;
	/** Set by a person in the server's settings; wins over everything else. */
	manual?: { ipv4?: string | null; ipv6?: string | null } | null;
	/** What the server reported about itself. */
	detected?: { ipv4?: string | null; ipv6?: string | null } | null;
	/** Mesh ranges beyond 100.64.0.0/10 that the organization uses. */
	meshRanges?: readonly string[];
};

/**
 * Where public DNS should point for a server: the address a person set,
 * then the registered one if it is public, then the one the server
 * detected. A private or mesh address is never returned.
 */
export const publicTarget = ({
	registered,
	manual,
	detected,
	meshRanges = [],
}: PublicTargetInput): PublicTarget => {
	const registeredIp = (registered ?? "").trim();
	const pick = (family: 4 | 6) => {
		const candidates: [string | null | undefined, PublicAddressSource][] = [
			[family === 4 ? manual?.ipv4 : manual?.ipv6, "manual"],
			[registeredIp, "registered"],
			[family === 4 ? detected?.ipv4 : detected?.ipv6, "detected"],
		];
		for (const [value, source] of candidates) {
			const ip = (value ?? "").trim();
			if (ipFamily(ip) === family && isPublicAddress(ip, meshRanges)) {
				return { ip, source };
			}
		}
		return null;
	};
	const v4 = pick(4);
	const v6 = pick(6);
	return {
		ipv4: v4?.ip ?? null,
		ipv6: v6?.ip ?? null,
		source: v4?.source ?? null,
		privateAddress:
			ipFamily(registeredIp) !== 0 && isPrivateAddress(registeredIp, meshRanges)
				? registeredIp
				: null,
	};
};

/**
 * Reads the output of `PUBLIC_ADDRESS_SCRIPT`: the source address of the
 * default route first (the server's own interface), then what a web echo
 * service saw, keeping only public addresses.
 */
export const parsePublicAddressOutput = (
	output: string,
	meshRanges: readonly string[] = [],
) => {
	const values = new Map<string, string>();
	for (const line of output.split("\n")) {
		const index = line.indexOf("=");
		if (index > 0) {
			values.set(line.slice(0, index).trim(), line.slice(index + 1).trim());
		}
	}
	const first = (family: 4 | 6, keys: string[]) => {
		for (const key of keys) {
			const ip = values.get(key) ?? "";
			if (ipFamily(ip) === family && isPublicAddress(ip, meshRanges)) {
				return ip;
			}
		}
		return null;
	};
	return {
		ipv4: first(4, ["route4", "web4"]),
		ipv6: first(6, ["route6", "web6"]),
	};
};

/**
 * One round trip that asks a server for its public addresses. The route
 * lookup costs nothing; the echo services cover servers behind 1:1 NAT,
 * whose interface only holds a private address.
 */
export const PUBLIC_ADDRESS_SCRIPT = [
	"echo route4=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \\([0-9.]*\\).*/\\1/p' | head -n1)",
	"echo route6=$(ip -6 route get 2606:4700:4700::1111 2>/dev/null | sed -n 's/.* src \\([0-9a-fA-F:]*\\).*/\\1/p' | head -n1)",
	"echo web4=$(curl -4 -fsS -m 5 https://ifconfig.me 2>/dev/null || curl -4 -fsS -m 5 https://icanhazip.com 2>/dev/null)",
	"echo web6=$(curl -6 -fsS -m 5 https://ifconfig.me 2>/dev/null || curl -6 -fsS -m 5 https://icanhazip.com 2>/dev/null)",
].join("; ");
