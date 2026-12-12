import { X509Certificate } from "node:crypto";

export type LogLimits = { maxSizeMb: number; maxFiles: number };

export const DEFAULT_LOG_LIMITS: LogLimits = { maxSizeMb: 50, maxFiles: 3 };

export const logOptions = (limits: LogLimits) => ({
	"max-size": `${limits.maxSizeMb}m`,
	"max-file": String(limits.maxFiles),
});

const LOG_KEYS = ["log-driver", "log-opts"];

export const daemonHasLogSettings = (config: Record<string, unknown>) =>
	LOG_KEYS.some((key) => key in config);

/**
 * Adds log limits to a daemon.json only when it says nothing about logging.
 * Every other key, and any log setting someone chose, stays as it was.
 */
export const mergeDaemonLogConfig = (
	config: Record<string, unknown>,
	limits: LogLimits = DEFAULT_LOG_LIMITS,
): { config: Record<string, unknown>; changed: boolean } => {
	if (daemonHasLogSettings(config)) return { config, changed: false };
	return {
		config: {
			...config,
			"log-driver": "json-file",
			"log-opts": logOptions(limits),
		},
		changed: true,
	};
};

/**
 * The same rule as mergeDaemonLogConfig, for server setup. Docker reads
 * daemon.json only when it starts: a fresh install is restarted here, an
 * existing Docker is left running and picks the limits up on its next restart.
 */
export const daemonLogScript = (limits: LogLimits = DEFAULT_LOG_LIMITS) => {
	const opts = JSON.stringify({
		"log-driver": "json-file",
		"log-opts": logOptions(limits),
	});
	return `
DAEMON_JSON=/etc/docker/daemon.json
$SUDO_CMD mkdir -p /etc/docker
if [ ! -s "$DAEMON_JSON" ]; then echo '{}' | $SUDO_CMD tee "$DAEMON_JSON" >/dev/null; fi
if ! command -v jq >/dev/null 2>&1; then
	echo " - jq is missing, container log limits were not set."
elif $SUDO_CMD jq -e 'has("log-driver") or has("log-opts")' "$DAEMON_JSON" >/dev/null 2>&1; then
	echo " - Docker already has log settings, left as they are."
elif $SUDO_CMD jq '. + ${opts}' "$DAEMON_JSON" > /tmp/dokploy-daemon.json 2>/dev/null; then
	$SUDO_CMD cp /tmp/dokploy-daemon.json "$DAEMON_JSON" && rm -f /tmp/dokploy-daemon.json
	if [ "$DOCKER_FRESH_INSTALL" = "1" ]; then
		$SUDO_CMD systemctl restart docker >/dev/null 2>&1 || $SUDO_CMD service docker restart >/dev/null 2>&1 || true
		echo " - Container logs capped at ${limits.maxSizeMb} MB x ${limits.maxFiles} files."
	else
		echo " - Container logs capped at ${limits.maxSizeMb} MB x ${limits.maxFiles} files once Docker restarts. Dokploy does not restart it for you."
	fi
else
	echo " - $DAEMON_JSON is not valid JSON, container log limits were not set."
fi
`;
};

export type SwarmLogDriver = { Name: string; Options?: Record<string, string> };

/**
 * A service's own log driver wins. Without one it gets json-file with the
 * default limits, unless the limits are turned off (size 0).
 */
export const serviceLogDriver = (
	own: { Name?: string; Options?: Record<string, string> } | null | undefined,
	limits: LogLimits | null,
): SwarmLogDriver | undefined => {
	if (own?.Name) {
		return { Name: own.Name, ...(own.Options && { Options: own.Options }) };
	}
	if (!limits || limits.maxSizeMb <= 0 || limits.maxFiles <= 0)
		return undefined;
	return { Name: "json-file", Options: logOptions(limits) };
};

export type PlatformImage = {
	id: string;
	repository: string;
	tag: string;
	createdAt: number;
	sizeBytes: number;
};

export const platformImageKind = (repository: string) => {
	const name = repository.toLowerCase();
	if (name === "dokploy/dokploy" || /^ghcr\.io\/[^/]+\/dokploy$/.test(name)) {
		return "dokploy" as const;
	}
	if (
		name === "traefik" ||
		name === "library/traefik" ||
		name.endsWith("/traefik")
	) {
		return "traefik" as const;
	}
	return null;
};

/**
 * Old Dokploy and Traefik images that can go: per kind, the unused ones older
 * than the running one, except the newest of those, so a rollback has
 * something to go back to. Newer unused images stay too (an update may be
 * about to start one). With nothing running the two newest stay.
 */
export const oldPlatformImages = (
	images: PlatformImage[],
	inUse: Set<string>,
): PlatformImage[] => {
	const out: PlatformImage[] = [];
	for (const kind of ["dokploy", "traefik"] as const) {
		const unique = [
			...new Map(
				images
					.filter((image) => platformImageKind(image.repository) === kind)
					.map((image) => [image.id, image]),
			).values(),
		].sort((a, b) => b.createdAt - a.createdAt);
		const running = unique.filter((image) => inUse.has(image.id));
		const candidates =
			running.length === 0
				? unique.slice(2)
				: unique
						.filter(
							(image) =>
								!inUse.has(image.id) &&
								image.createdAt <
									Math.min(...running.map((row) => row.createdAt)),
						)
						.slice(1);
		out.push(...candidates);
	}
	return out;
};

export type DiskPoint = { at: number; usedBytes: number };

export type DiskForecast = {
	/** Growth per day in bytes; negative when the disk is emptying. */
	bytesPerDay: number;
	/** Days until full at that rate, or null when it is not growing. */
	daysToFull: number | null;
};

const DAY_MS = 24 * 60 * 60_000;

/**
 * A straight line through the readings. Hidden (null days) unless there are
 * at least two days of readings and the disk grows steadily: noise around a
 * flat line, or growth under half a percent of the disk over the window, is
 * not a trend.
 */
export const forecastDisk = (
	points: DiskPoint[],
	totalBytes: number,
): DiskForecast => {
	if (points.length < 3 || totalBytes <= 0) {
		return { bytesPerDay: 0, daysToFull: null };
	}
	const xs = points.map((point) => point.at / DAY_MS);
	const ys = points.map((point) => point.usedBytes);
	const n = points.length;
	const meanX = xs.reduce((sum, x) => sum + x, 0) / n;
	const meanY = ys.reduce((sum, y) => sum + y, 0) / n;
	let sxy = 0;
	let sxx = 0;
	let syy = 0;
	for (let i = 0; i < n; i++) {
		const dx = (xs[i] as number) - meanX;
		const dy = (ys[i] as number) - meanY;
		sxy += dx * dy;
		sxx += dx * dx;
		syy += dy * dy;
	}
	const span = Math.max(...xs) - Math.min(...xs);
	if (sxx === 0 || span < 2) return { bytesPerDay: 0, daysToFull: null };
	const slope = sxy / sxx;
	const r2 = syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
	const latest = ys[ys.length - 1] as number;
	const growing = slope > 0 && slope * span >= totalBytes * 0.005 && r2 >= 0.5;
	if (!growing) return { bytesPerDay: slope, daysToFull: null };
	const intercept = meanY - slope * meanX;
	const lastX = xs[xs.length - 1] as number;
	const fitted = Math.max(latest, intercept + slope * lastX);
	const days = Math.max(0, (totalBytes - fitted) / slope);
	return { bytesPerDay: slope, daysToFull: Math.round(days) };
};

export type Grower = { category: string; bytes: number };

/** What grew between two readings, biggest first; shrinking parts are left out. */
export const topGrowers = (
	first: Record<string, number | undefined>,
	last: Record<string, number | undefined>,
): Grower[] =>
	Object.keys(last)
		.map((category) => ({
			category,
			bytes: (last[category] ?? 0) - (first[category] ?? 0),
		}))
		.filter((grower) => grower.bytes > 0)
		.sort((a, b) => b.bytes - a.bytes);

export const BACKUP_STALE_HOURS = 48;

/** True when there is no successful backup within the window. */
export const backupStale = (
	lastSuccessAt: Date | string | null | undefined,
	now: number,
	hours = BACKUP_STALE_HOURS,
) => {
	if (!lastSuccessAt) return true;
	const at = new Date(lastSuccessAt).getTime();
	if (!Number.isFinite(at)) return true;
	return now - at > hours * 3_600_000;
};

export const RIGHTSIZE_USE_RATIO = 0.3;
const MB = 1024 * 1024;

export type RightsizeInput = {
	limitBytes: number | null;
	reservationBytes: number | null;
	samples: number[];
	/** Samples must span this many days before anything is suggested. */
	spanDays: number;
};

export type RightsizeSuggestion = {
	reason: "no-limit" | "oversized";
	p95Bytes: number;
	suggestedBytes: number;
	currentBytes: number | null;
};

export const percentile = (values: number[], p: number) => {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const index = Math.min(
		sorted.length - 1,
		Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
	);
	return sorted[index] as number;
};

/** p95 x 1.5, rounded up to 64 MB below 1 GB and to 256 MB above. */
export const suggestedMemory = (p95Bytes: number) => {
	const raw = Math.max(64 * MB, p95Bytes * 1.5);
	const step = raw >= 1024 * MB ? 256 * MB : 64 * MB;
	return Math.ceil(raw / step) * step;
};

/**
 * A service with no memory limit, or one whose p95 use stays under 30% of
 * what it reserves or is capped at, gets a size. Needs a week of samples.
 */
export const rightsize = (
	input: RightsizeInput,
): RightsizeSuggestion | null => {
	if (input.samples.length < 24 || input.spanDays < 7) return null;
	const p95 = percentile(input.samples, 95);
	if (p95 <= 0) return null;
	const suggested = suggestedMemory(p95);
	const current = input.reservationBytes ?? input.limitBytes;
	if (!input.limitBytes && !input.reservationBytes) {
		return {
			reason: "no-limit",
			p95Bytes: p95,
			suggestedBytes: suggested,
			currentBytes: null,
		};
	}
	if (current && p95 < current * RIGHTSIZE_USE_RATIO && suggested < current) {
		return {
			reason: "oversized",
			p95Bytes: p95,
			suggestedBytes: suggested,
			currentBytes: current,
		};
	}
	return null;
};

/** `docker stats` memory such as "312.4MiB / 1.5GiB", first half, in bytes. */
export const parseMemoryUsage = (value: string) => {
	const match = /^\s*([\d.]+)\s*([KMGT]?i?B)/i.exec(value);
	if (!match) return 0;
	const units: Record<string, number> = {
		b: 1,
		kb: 1e3,
		kib: 1024,
		mb: 1e6,
		mib: MB,
		gb: 1e9,
		gib: 1024 * MB,
		tb: 1e12,
		tib: 1024 * 1024 * MB,
	};
	return Math.round(
		Number(match[1]) * (units[(match[2] as string).toLowerCase()] ?? 1),
	);
};

/** A Swarm task container is `<service>.<slot>.<task id>`. */
export const serviceOfContainer = (name: string) => {
	const parts = name.split(".");
	return parts.length >= 3 ? parts.slice(0, -2).join(".") : name;
};

export type SwarmServiceRow = {
	name: string;
	replicas: number | null;
	updatedAt: number;
	logDriver: string | null;
};

export const SERVICE_INVENTORY_SCRIPT = `docker service ls -q 2>/dev/null | xargs -r docker service inspect --format '{{.Spec.Name}}|{{if .Spec.Mode.Replicated}}{{.Spec.Mode.Replicated.Replicas}}{{else}}-{{end}}|{{.UpdatedAt}}|{{if .Spec.TaskTemplate.LogDriver}}{{.Spec.TaskTemplate.LogDriver.Name}}{{end}}' 2>/dev/null || true`;

export const parseServiceInventory = (stdout: string): SwarmServiceRow[] =>
	stdout
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => {
			const [name = "", replicas = "-", updated = "", driver = ""] =
				line.split("|");
			const count = Number(replicas);
			return {
				name,
				replicas: replicas === "-" || !Number.isFinite(count) ? null : count,
				updatedAt: Date.parse(updated.replace(/ \+0000 UTC$/, "Z")) || 0,
				logDriver: driver.trim() || null,
			};
		})
		.filter((row) => row.name);

export const STOPPED_DAYS = 30;

/** Services scaled to zero and untouched for 30 days or more. */
export const longStopped = (rows: SwarmServiceRow[], now: number) =>
	rows.filter(
		(row) =>
			row.replicas === 0 &&
			row.updatedAt > 0 &&
			now - row.updatedAt >= STOPPED_DAYS * DAY_MS,
	);

export type ExpiringCert = {
	domain: string;
	expiresAt: string;
	daysLeft: number;
	source: "acme" | "custom";
};

export const CERT_WARN_DAYS = 14;

export const certExpiry = (
	pem: string,
	now: number,
): { domain: string; expiresAt: Date; daysLeft: number } | null => {
	try {
		const cert = new X509Certificate(pem);
		const expiresAt = new Date(cert.validTo);
		const domain =
			cert.subjectAltName
				?.split(",")[0]
				?.replace(/^\s*DNS:/, "")
				.trim() ||
			/CN=([^\n,]+)/.exec(cert.subject)?.[1] ||
			"unknown";
		return {
			domain,
			expiresAt,
			daysLeft: Math.floor((expiresAt.getTime() - now) / DAY_MS),
		};
	} catch {
		return null;
	}
};

/** Certificates in a Traefik acme.json, from every resolver. */
export const acmeCertificates = (json: string): string[] => {
	try {
		const parsed = JSON.parse(json) as Record<
			string,
			{ Certificates?: { certificate?: string }[] | null } | null
		>;
		return Object.values(parsed ?? {})
			.flatMap((resolver) => resolver?.Certificates ?? [])
			.map((entry) => entry.certificate)
			.filter((value): value is string => !!value)
			.map((value) => Buffer.from(value, "base64").toString("utf8"));
	} catch {
		return [];
	}
};

export const expiringSoon = (
	pems: { pem: string; source: ExpiringCert["source"] }[],
	now: number,
	days = CERT_WARN_DAYS,
): ExpiringCert[] =>
	pems
		.map(({ pem, source }) => {
			const info = certExpiry(pem, now);
			return info
				? {
						domain: info.domain,
						expiresAt: info.expiresAt.toISOString(),
						daysLeft: info.daysLeft,
						source,
					}
				: null;
		})
		.filter((cert): cert is ExpiringCert => !!cert && cert.daysLeft <= days)
		.sort((a, b) => a.daysLeft - b.daysLeft);
