import type { MeshKind, MeshSettings } from "../../../db/schema";

/**
 * The interface each mesh client's traffic arrives on. Tailscale and
 * Headscale share the Tailscale client, whose interface is tailscale0.
 * NetBird's is wt0 unless `netbird up --interface-name` (or
 * NB_INTERFACE_NAME) set another one.
 */
export const DEFAULT_MESH_INTERFACE: Record<MeshKind, string> = {
	netbird: "wt0",
	tailscale: "tailscale0",
	headscale: "tailscale0",
};

/**
 * A Linux interface name: at most 15 characters (IFNAMSIZ less the NUL),
 * and here only letters, digits, dot, dash and underscore, since the name is
 * written into ufw and iptables commands that run as root.
 */
const INTERFACE_NAME = /^[a-zA-Z0-9_.-]{1,15}$/;

export const isInterfaceName = (value: unknown): value is string =>
	typeof value === "string" &&
	INTERFACE_NAME.test(value) &&
	// The kernel refuses these two (dev_valid_name).
	value !== "." &&
	value !== "..";

/**
 * The interface a network's traffic arrives on, or null when it isn't
 * known. A stored name that isn't valid never falls back to the default:
 * the rules for that network then match nothing.
 */
export const meshInterface = (provider: {
	kind: MeshKind | string;
	settings: Partial<MeshSettings> | null;
}): string | null => {
	const configured = provider.settings?.interfaceName;
	if (configured !== undefined && configured !== null && configured !== "") {
		return isInterfaceName(configured) ? configured : null;
	}
	return DEFAULT_MESH_INTERFACE[provider.kind as MeshKind] ?? null;
};
