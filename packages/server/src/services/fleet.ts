import { connect } from "node:net";
import { IS_CLOUD } from "../constants";
import { db } from "../db";
import { execAsync, execAsyncRemote } from "../utils/process/execAsync";
import { getPlatformDefaults } from "./abhash/platform-defaults";

export interface FleetServerRow {
	/** `null` for the Dokploy host itself, which has no server record. */
	serverId: string | null;
	name: string;
	ipAddress: string | null;
	serverType: "deploy" | "build" | "both" | "dokploy";
	reachable: boolean;
	/** Why the probe failed, when `reachable` is false. */
	error?: string;
	dockerVersion?: string;
	swarmState?: string;
	swarmRole?: string;
	traefikVersion?: string;
	containersRunning?: number;
	containersTotal?: number;
	diskUsedPercent?: number;
	memUsedPercent?: number;
	loadPerCore?: number;
	uptime?: string;
	kernel?: string;
	/** Physical capacity, for committed-vs-available comparisons. */
	cpuCores?: number;
	memoryTotalMb?: number;
	diskTotalMb?: number;
	os?: "linux" | "macos";
	osVersion?: string;
	arch?: string;
	/** A Mac build host: Docker is absent by design, not broken. */
	noDocker?: boolean;
	/**
	 * Hosting without Docker or root, such as a web space. Dokploy offers a
	 * terminal and reads what the account may see; nothing is deployed there.
	 */
	external?: boolean;
	/** Storage the account uses, on external hosting. */
	accountDiskMb?: number;
	/** Memory one process may use, on external hosting. */
	processMemoryMb?: number;
	/** The GitHub runner on a Mac build host. */
	macRunner?: { installed: boolean; jobs: number };
}

export interface FleetOverview {
	servers: FleetServerRow[];
	/** Values that differ across reachable servers, worth flagging. */
	drift: {
		dockerVersions: string[];
		traefikVersions: string[];
	};
}

/**
 * One round trip per server. Every field is optional on purpose: a host part
 * way through provisioning answers some of these and not others, and a
 * half-filled row is far more useful than a failed request.
 *
 * Plain POSIX sh: a Mac reached without sudo runs it in its login shell,
 * which is zsh, so no globs (zsh aborts on an unmatched one) and no bashisms.
 * Macs are build hosts for the GitHub runner and have no Docker by design,
 * so for them the probe reports the runner instead.
 */
export const FLEET_PROBE = `
os=$(uname -s 2>/dev/null || echo "")
arch=$(uname -m 2>/dev/null || echo "")
kernel=$(uname -r 2>/dev/null || echo "")
docker_version=""; swarm_state=""; swarm_role=""; traefik_version=""; containers_running=""; containers_total=""
if command -v docker >/dev/null 2>&1; then
docker_version=$(docker version --format "{{.Server.Version}}" 2>/dev/null || echo "")
swarm_state=$(docker info --format "{{.Swarm.LocalNodeState}}" 2>/dev/null || echo "")
swarm_role=$(docker info --format "{{if .Swarm.ControlAvailable}}manager{{else}}worker{{end}}" 2>/dev/null || echo "")
traefik_version=$(docker exec dokploy-traefik traefik version 2>/dev/null | awk '/Version:/ {print $2; exit}' || echo "")
containers_running=$(docker ps -q 2>/dev/null | wc -l | tr -d ' ')
containers_total=$(docker ps -aq 2>/dev/null | wc -l | tr -d ' ')
fi
os_version=""; runner_installed=""; runner_jobs=""
if [ "$os" = Darwin ]; then
os_version=$(sw_vers -productVersion 2>/dev/null || echo "")
disk_path=/; [ -d /System/Volumes/Data ] && disk_path=/System/Volumes/Data
disk_pct=$(df -P "$disk_path" 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5}')
disk_total=$(df -Pm "$disk_path" 2>/dev/null | awk 'NR==2 {print $2}')
mem_bytes=$(sysctl -n hw.memsize 2>/dev/null || echo "")
mem_total=$(echo "$mem_bytes" | awk '$1 > 0 {printf "%.0f", $1/1048576}')
page_size=$(pagesize 2>/dev/null || sysctl -n hw.pagesize 2>/dev/null || echo 4096)
mem_pct=$(vm_stat 2>/dev/null | awk -v ps="$page_size" -v total="$mem_bytes" '
  /page size of/ {for (i = 1; i <= NF; i++) if ($i == "of") ps = $(i + 1)}
  /^Pages active:/ || /^Pages wired down:/ || /^Pages occupied by compressor:/ {v = $NF; gsub(/[^0-9]/, "", v); used += v}
  END {if (total > 0) printf "%.0f", used * ps / total * 100}')
cores=$(sysctl -n hw.ncpu 2>/dev/null || echo 1)
load1=$(sysctl -n vm.loadavg 2>/dev/null | awk '{print $2}')
boot=$(sysctl -n kern.boottime 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "sec") {v = $(i + 2); gsub(/[^0-9]/, "", v); print v; exit}}')
up_secs=""; [ -n "$boot" ] && up_secs=$(( $(date +%s) - boot ))
home=$HOME
if [ "$(id -u)" = 0 ]; then
  case "\${SUDO_USER:-}" in
    ""|root|*[!A-Za-z0-9._-]*) ;;
    *) h=$(eval echo "~$SUDO_USER" 2>/dev/null); [ -d "$h" ] && home=$h ;;
  esac
fi
runner_installed=false; [ -x "$home/.dokploy-ci/runner/run.sh" ] && runner_installed=true
runner_jobs=$(find "$home/.dokploy-ci/jobs" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')
else
disk_pct=$(df -P / 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5}')
mem_pct=$(awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {if (t) printf "%.0f", (t-a)/t*100}' /proc/meminfo 2>/dev/null)
mem_total=$(awk '/^MemTotal:/ {printf "%.0f", $2/1024}' /proc/meminfo 2>/dev/null)
disk_total=$(df -Pm / 2>/dev/null | awk 'NR==2 {print $2}')
cores=$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)
load1=$(cut -d' ' -f1 /proc/loadavg 2>/dev/null || echo "")
up_secs=$(awk '{print int($1)}' /proc/uptime 2>/dev/null)
fi
uptime_s=$(echo "$up_secs" | awk '$1 != "" {s=int($1); d=int(s/86400); h=int(s%86400/3600); m=int(s%3600/60); o=""; if (d) o=d (d==1?" day, ":" days, "); if (d||h) o=o h (h==1?" hour, ":" hours, "); print o m (m==1?" minute":" minutes")}')
printf '{"os":"%s","osVersion":"%s","arch":"%s","dockerVersion":"%s","swarmState":"%s","swarmRole":"%s","traefikVersion":"%s","containersRunning":"%s","containersTotal":"%s","diskUsedPercent":"%s","memUsedPercent":"%s","memoryTotalMb":"%s","diskTotalMb":"%s","cores":"%s","load1":"%s","uptime":"%s","kernel":"%s","runnerInstalled":"%s","runnerJobs":"%s"}\\n' \\
  "$os" "$os_version" "$arch" "$docker_version" "$swarm_state" "$swarm_role" "$traefik_version" "$containers_running" "$containers_total" "$disk_pct" "$mem_pct" "$mem_total" "$disk_total" "$cores" "$load1" "$uptime_s" "$kernel" "$runner_installed" "$runner_jobs"
`;

/** The probe's JSON line; every value is a string and may be empty. */
export interface RawProbe {
	os?: string;
	osVersion?: string;
	arch?: string;
	dockerVersion?: string;
	swarmState?: string;
	swarmRole?: string;
	traefikVersion?: string;
	containersRunning?: string;
	containersTotal?: string;
	diskUsedPercent?: string;
	memUsedPercent?: string;
	memoryTotalMb?: string;
	diskTotalMb?: string;
	cores?: string;
	load1?: string;
	uptime?: string;
	kernel?: string;
	runnerInstalled?: string;
	runnerJobs?: string;
}

type FleetTarget = Pick<
	FleetServerRow,
	"serverId" | "name" | "ipAddress" | "serverType"
>;

const num = (value: string | undefined) => {
	const parsed = Number.parseFloat(value ?? "");
	return Number.isFinite(parsed) ? parsed : undefined;
};

const text = (value: string | undefined) => {
	const trimmed = value?.trim();
	return trimmed ? trimmed : undefined;
};

/**
 * Turns the probe's JSON into a row. A Linux host without a Docker answer
 * is broken; a Mac without Docker is a runner host working as intended.
 */
export const fleetRowFromProbe = (
	base: FleetTarget,
	raw: RawProbe,
): FleetServerRow => {
	const osName = text(raw.os);
	const os =
		osName === "Darwin"
			? ("macos" as const)
			: osName
				? ("linux" as const)
				: undefined;
	const dockerVersion = text(raw.dockerVersion);
	const noDocker = os === "macos" && !dockerVersion;
	const reachable = Boolean(dockerVersion) || noDocker;
	const cores = num(raw.cores) || 1;
	const load1 = num(raw.load1);
	const swarmState = text(raw.swarmState);

	return {
		...base,
		reachable,
		error: reachable ? undefined : "Docker didn't answer on this host.",
		os,
		osVersion: text(raw.osVersion),
		arch: text(raw.arch),
		noDocker: noDocker || undefined,
		macRunner:
			os === "macos"
				? {
						installed: text(raw.runnerInstalled) === "true",
						jobs: num(raw.runnerJobs) ?? 0,
					}
				: undefined,
		dockerVersion,
		swarmState,
		swarmRole: swarmState === "active" ? text(raw.swarmRole) : undefined,
		traefikVersion: text(raw.traefikVersion),
		containersRunning: noDocker ? undefined : num(raw.containersRunning),
		containersTotal: noDocker ? undefined : num(raw.containersTotal),
		diskUsedPercent: num(raw.diskUsedPercent),
		memUsedPercent: num(raw.memUsedPercent),
		cpuCores: num(raw.cores),
		memoryTotalMb: num(raw.memoryTotalMb),
		diskTotalMb: num(raw.diskTotalMb),
		loadPerCore:
			load1 === undefined ? undefined : Math.round((load1 / cores) * 100) / 100,
		uptime: text(raw.uptime),
		kernel: text(raw.kernel),
	};
};

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
	Promise.race([
		promise,
		new Promise<T>((_, reject) =>
			setTimeout(
				() => reject(new Error(`Probe timed out after ${ms / 1000}s`)),
				ms,
			),
		),
	]);

const probeOne = async (
	base: FleetTarget,
	timeoutMs: number,
): Promise<FleetServerRow> => {
	try {
		const { stdout } = await withTimeout(
			base.serverId
				? execAsyncRemote(base.serverId, FLEET_PROBE)
				: execAsync(FLEET_PROBE),
			timeoutMs,
		);
		const raw = JSON.parse(stdout.trim().split("\n").pop() ?? "{}") as RawProbe;
		return fleetRowFromProbe(base, raw);
	} catch (error) {
		return {
			...base,
			reachable: false,
			error:
				error instanceof Error ? error.message : "Could not reach this server.",
		};
	}
};

/**
 * A web space shares its machine, so /proc and df describe the provider's
 * hardware and other customers. Only the account's own figures are read.
 */
export const HOSTING_PROBE = `
used=$(timeout 8 du -sk "$HOME" 2>/dev/null | awk '{print int($1/1024)}')
mem=$(ulimit -m 2>/dev/null)
case "$mem" in ''|*[!0-9]*) mem="" ;; *) mem=$((mem / 1024)) ;; esac
printf '{"accountDiskMb":"%s","processMemoryMb":"%s"}\\n' "$used" "$mem"
`;

const probeHosting = async (
	base: FleetTarget,
	timeoutMs: number,
): Promise<FleetServerRow> => {
	try {
		const { stdout } = await withTimeout(
			execAsyncRemote(base.serverId, HOSTING_PROBE),
			timeoutMs,
		);
		const raw = JSON.parse(stdout.trim().split("\n").pop() ?? "{}") as Record<
			string,
			string
		>;
		return {
			...base,
			external: true,
			reachable: true,
			accountDiskMb: num(raw.accountDiskMb),
			processMemoryMb: num(raw.processMemoryMb),
		};
	} catch (error) {
		return {
			...base,
			external: true,
			reachable: false,
			error:
				error instanceof Error ? error.message : "Could not reach this server.",
		};
	}
};

/** Without a login the only honest answer is whether the port accepts a connection. */
export const probeExternal = (
	base: FleetTarget,
	port: number,
	timeoutMs: number,
): Promise<FleetServerRow> =>
	new Promise((resolve) => {
		const socket = connect({ host: base.ipAddress ?? "", port });
		const finish = (error?: string) => {
			socket.destroy();
			resolve({ ...base, external: true, reachable: !error, error });
		};
		socket.setTimeout(timeoutMs, () =>
			finish(`No answer on port ${port} after ${timeoutMs / 1000}s`),
		);
		socket.once("connect", () => finish());
		socket.once("error", (error) => finish(error.message));
	});

const distinct = (values: (string | undefined)[]) => [
	...new Set(values.filter((value): value is string => Boolean(value))),
];

/**
 * Probes every server in the organization at once, so drift and headroom are
 * visible as a fleet rather than one server page at a time.
 */
export const getFleetOverview = async (
	organizationId: string,
	{ includeLocal = true }: { includeLocal?: boolean } = {},
): Promise<FleetOverview> => {
	const servers = await db.query.server.findMany({
		where: (fields, { eq }) => eq(fields.organizationId, organizationId),
		columns: {
			serverId: true,
			name: true,
			ipAddress: true,
			serverType: true,
			serverStatus: true,
			port: true,
			sshKeyId: true,
		},
	});
	// On Dokploy Cloud "inactive" means an unpaid server. Self-hosted, nothing
	// sets it on its own, so it marks hosting that nothing is deployed to.
	const external = new Map(
		servers
			.filter((entry) => !IS_CLOUD && entry.serverStatus === "inactive")
			.map((entry) => [entry.serverId, entry]),
	);

	const targets: FleetTarget[] = servers.map((entry) => ({
		serverId: entry.serverId,
		name: entry.name,
		ipAddress: entry.ipAddress,
		serverType: entry.serverType,
	}));

	if (includeLocal) {
		targets.unshift({
			serverId: null,
			name: "Dokploy host",
			ipAddress: null,
			serverType: "dokploy",
		});
	}

	const { fleetProbeTimeoutSeconds } = await getPlatformDefaults();
	const rows = await Promise.all(
		targets.map((target) => {
			const timeoutMs = fleetProbeTimeoutSeconds * 1000;
			const hosting = target.serverId && external.get(target.serverId);
			if (!hosting) return probeOne(target, timeoutMs);
			return hosting.sshKeyId
				? probeHosting(target, timeoutMs)
				: probeExternal(target, hosting.port, timeoutMs);
		}),
	);
	// Macs run the GitHub runner without Docker, so they never count
	// towards Docker version drift.
	const reachable = rows.filter((row) => row.reachable);

	return {
		servers: rows,
		drift: {
			dockerVersions: distinct(
				reachable
					.filter((row) => row.os !== "macos")
					.map((row) => row.dockerVersion),
			),
			traefikVersions: distinct(reachable.map((row) => row.traefikVersion)),
		},
	};
};
