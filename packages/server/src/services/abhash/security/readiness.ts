export type ReadinessState =
	| "protected"
	| "partial"
	| "exposed"
	| "not-at-risk";

export type ReadinessLayer = {
	id: "https" | "mesh" | "ssh" | "secrets" | "actions" | "ssh-keys";
	name: string;
	state: ReadinessState;
	detail: string;
};

export type ReadinessInput = {
	https: {
		on: boolean;
		traefikVersion: string | null;
		supported: boolean;
	};
	mesh: {
		provider: "netbird" | "headscale" | "tailscale" | null;
		rosenpass: boolean;
	};
	/** overMesh: set to connect over the mesh and has a mesh address, as the SSH pool decides. */
	servers: Array<{ name: string; overMesh: boolean }>;
};

/**
 * One honest line per layer. Kept pure so the card and its tests read the
 * same rules.
 */
export const deriveReadiness = (input: ReadinessInput): ReadinessLayer[] => {
	const { https, mesh, servers } = input;
	const overMesh = servers.filter((s) => s.overMesh);
	const pqMesh = mesh.provider === "netbird" && mesh.rosenpass;

	const httpsLayer: ReadinessLayer = https.on
		? {
				id: "https",
				name: "HTTPS to your apps",
				state: "protected",
				detail: "Traefik offers hybrid ML-KEM (X25519MLKEM768) first.",
			}
		: https.supported
			? {
					id: "https",
					name: "HTTPS to your apps",
					state: "partial",
					detail:
						"Traefik's built-in default already offers hybrid ML-KEM to browsers that support it. Turn it on here to pin it and set TLS 1.2 as the minimum.",
				}
			: {
					id: "https",
					name: "HTTPS to your apps",
					state: "exposed",
					detail: https.traefikVersion
						? `Traefik ${https.traefikVersion} has no hybrid ML-KEM. Update Traefik to 3.5 or later.`
						: "Couldn't read the Traefik version.",
				};

	const meshLayer: ReadinessLayer = !mesh.provider
		? {
				id: "mesh",
				name: "Server mesh",
				state: "exposed",
				detail: "No mesh. Servers talk over the public network.",
			}
		: pqMesh
			? {
					id: "mesh",
					name: "Server mesh",
					state: "protected",
					detail:
						"NetBird with Rosenpass: post-quantum keys on top of WireGuard. Peers without Rosenpass still connect, without it.",
				}
			: {
					id: "mesh",
					name: "Server mesh",
					state: "partial",
					detail:
						mesh.provider === "netbird"
							? "WireGuard with classical key exchange. Turn on Rosenpass in Secure network."
							: "WireGuard with classical key exchange. Rosenpass is only available with NetBird.",
				};

	const sshLayer: ReadinessLayer =
		servers.length === 0
			? {
					id: "ssh",
					name: "Dokploy to servers (SSH)",
					state: "partial",
					detail:
						"No remote servers. SSH uses classical key exchange when you add one.",
				}
			: {
					id: "ssh",
					name: "Dokploy to servers (SSH)",
					state:
						overMesh.length === servers.length && pqMesh
							? "protected"
							: "partial",
					detail: `Classical key exchange. ${overMesh.length} of ${servers.length} server${servers.length === 1 ? "" : "s"} reached over the mesh, so that SSH runs inside the mesh tunnel${pqMesh ? ", which has Rosenpass" : ""}.`,
				};

	return [
		httpsLayer,
		meshLayer,
		sshLayer,
		{
			id: "secrets",
			name: "Secrets at rest",
			state: "not-at-risk",
			detail: "AES-256-GCM. Quantum computers don't break it in practice.",
		},
		{
			id: "actions",
			name: "GitHub Actions secrets",
			state: "partial",
			detail:
				"Sealed with a libsodium sealed box (X25519), which GitHub requires. Dokploy can't change it.",
		},
		{
			id: "ssh-keys",
			name: "SSH keys",
			state: "not-at-risk",
			detail:
				"Ed25519 signatures. Recorded traffic can't be decrypted later by breaking a signature, so this isn't a harvest-now risk.",
		},
	];
};

/** `netbird status` says whether Rosenpass is on; null when it doesn't say. */
export const parseRosenpass = (output: string): boolean | null => {
	try {
		const parsed = JSON.parse(output) as Record<string, unknown>;
		if (typeof parsed.rosenpassEnabled === "boolean")
			return parsed.rosenpassEnabled;
	} catch {}
	const match = output.match(
		/(?:Quantum resistance|Rosenpass)[^:\n]*:\s*(true|false|on|off)/i,
	);
	if (!match) return null;
	return /true|on/i.test(match[1] ?? "");
};

export const rosenpassCommand = (on: boolean) =>
	on
		? "netbird up --enable-rosenpass --rosenpass-permissive"
		: "netbird up --enable-rosenpass=false";
