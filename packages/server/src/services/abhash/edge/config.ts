import type { FileConfig, HttpRouter } from "../../../utils/traefik/file-types";

export type EdgeDomain = {
	host: string;
	path: string | null;
	https: boolean;
	uniqueConfigKey: number;
	certificateType: "letsencrypt" | "none" | "custom" | null;
	customCertResolver: string | null;
	customEntrypoint: string | null;
	enabled: boolean;
};

export const edgeConfigName = (appName: string) => `edge-${appName}`;

const ipv4 = (value: string) => {
	const parts = value.trim().split(".").map(Number);
	if (
		parts.length !== 4 ||
		parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
	) {
		return null;
	}
	return parts.reduce((total, octet) => total * 256 + octet, 0);
};

const inRange = (range: string, ip: number) => {
	const [base, prefixText] = range.split("/");
	const start = ipv4(base ?? "");
	const prefix = Number(prefixText ?? 32);
	if (start === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32)
		return false;
	const size = 2 ** (32 - prefix);
	return Math.floor(start / size) === Math.floor(ip / size);
};

/**
 * Addresses a mesh hands out; nobody outside it can open them. That is
 * 100.64.0.0/10, plus the ranges of the organization's networks when the
 * caller knows them (NetBird can use a range of its own).
 */
export const isMeshAddress = (ip: string, ranges: readonly string[] = []) => {
	const value = ipv4(ip);
	if (value === null) return false;
	return ["100.64.0.0/10", ...ranges].some((range) => inRange(range, value));
};

const punycode = (host: string) => {
	try {
		return new URL(`http://${host}`).hostname;
	} catch {
		return host;
	}
};

const ruleFor = (domain: EdgeDomain) =>
	`Host(\`${punycode(domain.host)}\`)${
		domain.path && domain.path !== "/"
			? ` && PathPrefix(\`${domain.path}\`)`
			: ""
	}`;

const tlsFor = (domain: EdgeDomain): HttpRouter["tls"] => {
	if (domain.certificateType === "letsencrypt")
		return { certResolver: "letsencrypt" };
	if (domain.certificateType === "custom" && domain.customCertResolver)
		return { certResolver: domain.customCertResolver };
	// "none": the websecure entry point's default, or an uploaded wildcard
	// picked by SNI.
	return {};
};

/**
 * Routers on the main server's Traefik that pass a remote server's domains
 * over the mesh to that server's own Traefik, which still applies the
 * domain's middlewares. Returns null when nothing should be routed.
 */
export const buildEdgeConfig = (
	appName: string,
	domains: EdgeDomain[],
	targetIp: string,
): FileConfig | null => {
	const routed = domains.filter(
		(domain) => domain.enabled && !domain.customEntrypoint && domain.host,
	);
	if (routed.length === 0 || !targetIp) return null;

	const name = edgeConfigName(appName);
	const httpService = `${name}-http`;
	const httpsService = `${name}-https`;
	// One per file: Traefik skips a name that another file already defined.
	const transport = `${name}-transport`;
	const routers: Record<string, HttpRouter> = {};
	const services: NonNullable<NonNullable<FileConfig["http"]>["services"]> = {};

	for (const domain of routed) {
		const rule = ruleFor(domain);
		const key = `${name}-${domain.uniqueConfigKey}`;
		if (domain.https) {
			routers[key] = {
				rule,
				service: httpsService,
				entryPoints: ["web"],
				middlewares: ["redirect-to-https"],
			};
			routers[`${key}-websecure`] = {
				rule,
				service: httpsService,
				entryPoints: ["websecure"],
				tls: tlsFor(domain),
			};
		} else {
			routers[key] = {
				rule,
				service: httpService,
				entryPoints: ["web"],
			};
		}
	}

	const usesHttps = routed.some((domain) => domain.https);
	const usesHttp = routed.some((domain) => !domain.https);
	if (usesHttp) {
		services[httpService] = {
			loadBalancer: {
				servers: [{ url: `http://${targetIp}:80` }],
				passHostHeader: true,
			},
		};
	}
	if (usesHttps) {
		// The remote web router of an HTTPS domain only redirects, and it
		// cannot trust X-Forwarded-Proto from us, so HTTPS traffic has to land
		// on its websecure entry point.
		services[httpsService] = {
			loadBalancer: {
				servers: [{ url: `https://${targetIp}:443` }],
				passHostHeader: true,
				serversTransport: transport,
			},
		};
	}

	return {
		http: {
			routers,
			services,
			...(usesHttps && {
				serversTransports: {
					// The remote certificate is issued for the public host, not the
					// mesh address, and the hop already runs inside the mesh.
					[transport]: { insecureSkipVerify: true },
				},
			}),
		},
	};
};
