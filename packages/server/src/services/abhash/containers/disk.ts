import {
	type ContainerDisk,
	shortId,
} from "../../../utils/docker/container-disk";
import {
	type DockerOutputPeek,
	peekDockerOutput,
	type ScanResult,
	SYSTEM_DF_VERBOSE,
} from "../../../utils/docker/disk-usage-cache";
import { getPlatformDefaults } from "../platform-defaults";
import { quoteForShell } from "../ssh/elevate";

/**
 * One command per server: which image and named volumes each container uses,
 * and the size of every json-file log. Logs are read through a small
 * container, because the Dokploy container can't see Docker's data dir.
 * `LOGS-OK` follows only a clean scan, so it tells a missing log apart from
 * logs that couldn't be read.
 */
export const containerDiskScript = (helperImage: string) => `
ids=$(docker ps -aq --no-trunc 2>/dev/null)
if [ -n "$ids" ]; then docker inspect --format 'C|{{.Id}}|{{.Image}}|{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}},{{end}}{{end}}' $ids 2>/dev/null; fi
d=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null); d=\${d:-/var/lib/docker}
docker run --rm --label com.abhash.disk-scan=1 -v "$d/containers":/c:ro --entrypoint sh ${quoteForShell(helperImage)} -c ${quoteForShell(
	"find /c -type f -name '*-json.log*' -exec stat -c 'L|%s|%n' {} + 2>/dev/null && echo LOGS-OK",
)} 2>/dev/null
true
`;

type DfEntry = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" ? value : "");

const DECIMAL_UNITS: Record<string, number> = {
	B: 1,
	KB: 1e3,
	MB: 1e6,
	GB: 1e9,
	TB: 1e12,
};

/**
 * `docker system df -v` prints "12kB" or "12kB (virtual 180MB)" for a
 * container, in decimal units (go-units HumanSize).
 */
const sizeOf = (value: unknown): number | null => {
	const raw = text(value).split("(")[0]?.trim() ?? "";
	const match = raw.match(/^([\d.]+)\s*([KMGT]?B)$/i);
	if (!match) return null;
	const bytes =
		Number(match[1]) * (DECIMAL_UNITS[(match[2] ?? "").toUpperCase()] ?? 0);
	return Number.isFinite(bytes) ? Math.round(bytes) : null;
};

/**
 * Per container disk use, keyed by short ID, from `docker system df -v`
 * and the output of {@link containerDiskScript}. Either may be empty when it
 * failed; the sizes it would have given are then null.
 */
export const parseContainerDisk = (
	dfStdout: string,
	scanStdout: string,
): Record<string, ContainerDisk> => {
	let df: {
		Images?: DfEntry[];
		Containers?: DfEntry[];
		Volumes?: DfEntry[];
	} = {};
	try {
		df = JSON.parse(dfStdout.trim() || "{}");
	} catch {
		df = {};
	}

	const writable = new Map<string, number | null>();
	for (const entry of df.Containers ?? []) {
		const id = shortId(text(entry.ID));
		if (id) writable.set(id, sizeOf(entry.Size));
	}
	const images = new Map<string, { name: string; bytes: number | null }>();
	for (const entry of df.Images ?? []) {
		const id = shortId(text(entry.ID));
		if (!id) continue;
		const repo = text(entry.Repository);
		const tag = text(entry.Tag);
		images.set(id, {
			name: repo && repo !== "<none>" ? `${repo}:${tag || "latest"}` : id,
			bytes: sizeOf(entry.Size),
		});
	}
	const volumeSizes = new Map<string, number | null>();
	for (const entry of df.Volumes ?? []) {
		const name = text(entry.Name);
		if (name) volumeSizes.set(name, sizeOf(entry.Size));
	}

	const scanned: { id: string; image: string; volumes: string[] }[] = [];
	const logs = new Map<string, number>();
	let logsRead = false;
	for (const line of scanStdout.split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "LOGS-OK") {
			logsRead = true;
		} else if (trimmed.startsWith("C|")) {
			const [, id = "", image = "", mounts = ""] = trimmed.split("|");
			if (!id) continue;
			scanned.push({
				id: shortId(id),
				image: shortId(image),
				// A volume mounted at two paths is listed twice.
				volumes: [...new Set(mounts.split(",").filter(Boolean))],
			});
		} else if (trimmed.startsWith("L|")) {
			const [, size = "", path = ""] = trimmed.split("|");
			// /c/<full id>/<full id>-json.log[.N]
			const dir = path.split("/")[2] ?? "";
			const bytes = Number(size);
			if (!dir || !Number.isFinite(bytes)) continue;
			const id = shortId(dir);
			logs.set(id, (logs.get(id) ?? 0) + bytes);
		}
	}

	const mountCount = new Map<string, number>();
	for (const container of scanned) {
		for (const name of container.volumes) {
			mountCount.set(name, (mountCount.get(name) ?? 0) + 1);
		}
	}

	const out: Record<string, ContainerDisk> = {};
	const ids = new Set([...writable.keys(), ...scanned.map((c) => c.id)]);
	const byId = new Map(scanned.map((c) => [c.id, c]));
	for (const id of ids) {
		const container = byId.get(id);
		const image = container?.image ? images.get(container.image) : undefined;
		out[id] = {
			writableBytes: writable.get(id) ?? null,
			logBytes: logsRead ? (logs.get(id) ?? 0) : null,
			image:
				container?.image && image
					? { id: container.image, name: image.name, bytes: image.bytes }
					: container?.image
						? { id: container.image, name: container.image, bytes: null }
						: null,
			// Without an inspect record the mounts are unknown, not empty.
			volumes: container
				? container.volumes.map((name) => ({
						name,
						bytes: volumeSizes.get(name) ?? null,
						shared: (mountCount.get(name) ?? 0) > 1,
					}))
				: null,
		};
	}
	return out;
};

/** The helper container reads every log file, so its result is kept longer than the df scan. */
export const CONTAINER_LOG_SCAN_TTL_MS = 5 * 60_000;

/**
 * Disk use of every container on a server, without waiting for the scans:
 * `docker system df -v` can take 40 s on a busy host. Sizes stay null until
 * both scans have answered once; a failed scan leaves its sizes unknown.
 */
export const getContainerDisk = async (
	serverId?: string | null,
): Promise<ScanResult<Record<string, ContainerDisk>>> => {
	const { helperImage } = await getPlatformDefaults();
	const failed: DockerOutputPeek = { stdout: "", scanning: false, at: null };
	const [df, scan] = await Promise.all([
		peekDockerOutput(serverId, SYSTEM_DF_VERBOSE).catch(() => failed),
		peekDockerOutput(serverId, containerDiskScript(helperImage), {
			maxAgeMs: CONTAINER_LOG_SCAN_TTL_MS,
		}).catch(() => failed),
	]);
	const ats = [df.at, scan.at].filter((at): at is number => at !== null);
	return {
		data:
			df.stdout === null || scan.stdout === null
				? null
				: parseContainerDisk(df.stdout, scan.stdout),
		scanning: df.scanning || scan.scanning,
		updatedAt: ats.length ? Math.min(...ats) : null,
	};
};
