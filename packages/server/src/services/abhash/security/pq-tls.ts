import { stringify } from "yaml";

export const PQ_TLS_FILE = "dokploy-tls-options.yml";

/**
 * Traefik's curve-name table gained X25519MLKEM768 in 3.5.0, the first
 * release built with Go 1.24. Older Traefik rejects the whole TLS option
 * when it sees a name it doesn't know, so the file is only written for 3.5+.
 */
export const PQ_TLS_MIN_TRAEFIK = "3.5.0";

export const PQ_CURVES = ["X25519MLKEM768", "X25519", "CurveP256"];

const parts = (version: string) => {
	const match = version
		.trim()
		.replace(/^v/, "")
		.match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
	return match
		? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)]
		: null;
};

export const traefikSupportsHybridPq = (version: string | null | undefined) => {
	if (!version) return false;
	const have = parts(version);
	const need = parts(PQ_TLS_MIN_TRAEFIK);
	if (!have || !need) return false;
	for (let i = 0; i < 3; i++) {
		if ((have[i] ?? 0) !== (need[i] ?? 0))
			return (have[i] ?? 0) > (need[i] ?? 0);
	}
	return true;
};

/** Traefik's default TLS option: hybrid ML-KEM first, TLS 1.2 at least. */
export const pqTlsOptions = () => ({
	tls: {
		options: {
			default: {
				minVersion: "VersionTLS12",
				curvePreferences: PQ_CURVES,
			},
		},
	},
});

export const pqTlsYaml = () =>
	`# Written by Dokploy (Security > Post-quantum HTTPS). Remove it there, not here.\n${stringify(pqTlsOptions())}`;

/** True when another dynamic file already defines the default TLS option. */
export const definesDefaultTlsOption = (yamlText: string) =>
	/^\s*tls\s*:/m.test(yamlText) &&
	/^\s*options\s*:/m.test(yamlText) &&
	/^\s+default\s*:/m.test(yamlText);
