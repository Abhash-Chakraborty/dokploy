import { posix } from "node:path";
import { parse } from "yaml";

export type ComposeProtocol = "tcp" | "udp";

export interface ComposePort {
	host?: number;
	hostIp?: string;
	container: number;
	protocol: ComposeProtocol;
}

export interface ComposeVolume {
	type: "bind" | "volume" | "tmpfs" | "other";
	source?: string;
	target: string;
	readOnly: boolean;
}

export interface ComposeHttpGuess {
	port: number;
	reason: string;
}

export interface ComposeServiceInfo {
	name: string;
	image?: string;
	build?: { context: string; dockerfile: string };
	ports: ComposePort[];
	expose: number[];
	httpGuess: ComposeHttpGuess | null;
	envRefs: string[];
	envFile?: string[];
	dependsOn: string[];
	volumes: ComposeVolume[];
	containerName?: string;
	profiles: string[];
	networkMode?: string;
	extends?: { service: string; file?: string };
}

export type ComposeEnvSource = "${}" | "env_file" | ".env.example";

export interface ComposeEnvVar {
	key: string;
	required: boolean;
	default?: string;
	from: ComposeEnvSource;
	services: string[];
}

export type ComposeWarningKind =
	| "host-port"
	| "container-name"
	| "bind-mount"
	| "privileged"
	| "network-mode-host"
	| "build-context-outside"
	| "env-file-missing";

export interface ComposeWarning {
	service: string;
	kind: ComposeWarningKind;
	message: string;
}

export interface ComposeSuggestedDomain {
	service: string;
	port: number;
}

export interface ComposeAnalysis {
	services: ComposeServiceInfo[];
	env: ComposeEnvVar[];
	warnings: ComposeWarning[];
	suggestedDomains: ComposeSuggestedDomain[];
	include: string[];
	error: string | null;
}

export interface AnalyzeComposeOptions {
	/** Contents of the repository's .env.example (or .env.sample). */
	envExample?: string;
	/**
	 * Files that exist, relative to the Compose file's folder. When given,
	 * env_file entries that are missing produce a warning.
	 */
	files?: string[];
	/** Compose file path inside the repository, to tell where the repository ends. */
	composePath?: string;
}

export interface ComposeInterpolation {
	name: string;
	required: boolean;
	default?: string;
}

/** Keys Dokploy writes into the .env next to the Compose file on every deploy. */
export const DOKPLOY_PROVIDED_ENV = [
	"APP_NAME",
	"COMPOSE_PROJECT_NAME",
	"DOCKER_CONFIG",
	"COMPOSE_PREFIX",
] as const;

const NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

const closingBrace = (text: string, open: number) => {
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === "{") depth++;
		else if (text[i] === "}") {
			depth--;
			if (depth === 0) return i;
		}
	}
	return -1;
};

/**
 * Finds Compose interpolations in one string: $VAR, ${VAR}, ${VAR:-default},
 * ${VAR-default}, ${VAR:?error}, ${VAR?error}, ${VAR:+alt}. $$ is a literal $.
 */
export const findInterpolations = (text: string): ComposeInterpolation[] => {
	const found: ComposeInterpolation[] = [];
	let i = 0;
	while (i < text.length) {
		if (text[i] !== "$") {
			i++;
			continue;
		}
		const next = text[i + 1];
		if (next === "$") {
			i += 2;
			continue;
		}
		if (next === "{") {
			const end = closingBrace(text, i + 1);
			if (end < 0) break;
			const inner = text.slice(i + 2, end);
			const name = NAME.exec(inner)?.[0];
			if (name) {
				const rest = inner.slice(name.length);
				const op = /^(:?[-?+])/.exec(rest)?.[1];
				const arg = op ? rest.slice(op.length) : "";
				if (!op) {
					found.push({ name, required: true });
				} else if (op.endsWith("-")) {
					found.push({ name, required: false, default: arg });
				} else if (op.endsWith("?")) {
					found.push({ name, required: true });
				} else {
					found.push({ name, required: false });
				}
				for (const nested of findInterpolations(arg)) {
					found.push({ ...nested, required: false });
				}
			}
			i = end + 1;
			continue;
		}
		const bare = NAME.exec(text.slice(i + 1))?.[0];
		if (bare) {
			found.push({ name: bare, required: true });
			i += 1 + bare.length;
			continue;
		}
		i++;
	}
	return found;
};

/** Replaces interpolations with values (or their defaults) and $$ with $. */
export const interpolate = (
	text: string,
	values: Record<string, string> = {},
): string => {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		if (ch !== "$") {
			out += ch;
			i++;
			continue;
		}
		const next = text[i + 1];
		if (next === "$") {
			out += "$";
			i += 2;
			continue;
		}
		if (next === "{") {
			const end = closingBrace(text, i + 1);
			if (end < 0) {
				out += text.slice(i);
				break;
			}
			const inner = text.slice(i + 2, end);
			const name = NAME.exec(inner)?.[0] ?? "";
			const rest = inner.slice(name.length);
			const op = /^(:?[-?+])/.exec(rest)?.[1];
			const arg = op ? rest.slice(op.length) : "";
			const value = values[name];
			const unset = op?.startsWith(":") ? !value : value === undefined;
			if (op?.endsWith("-")) out += unset ? interpolate(arg, values) : value;
			else if (op?.endsWith("+")) out += unset ? "" : interpolate(arg, values);
			else out += value ?? "";
			i = end + 1;
			continue;
		}
		const bare = NAME.exec(text.slice(i + 1))?.[0];
		if (bare) {
			out += values[bare] ?? "";
			i += 1 + bare.length;
			continue;
		}
		out += ch;
		i++;
	}
	return out;
};

/**
 * Keys set in dotenv-style text. Deploys read env with dotenv, which also
 * takes `KEY: value`, so that form counts as set too.
 */
export const parseEnvText = (text: string) => {
	const values = new Map<string, string>();
	for (const raw of text.split(/\r?\n/)) {
		const match =
			/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)(?:\s*=|:\s)(.*)$/.exec(raw);
		if (!match) continue;
		let value = (match[2] ?? "").trim();
		const quote = value[0];
		if ((quote === '"' || quote === "'") && value.endsWith(quote)) {
			value = value.slice(1, -1);
		} else {
			value = value.replace(/\s+#.*$/, "");
		}
		values.set(match[1] as string, value);
	}
	return values;
};

/** Variables the file needs that the service env doesn't set yet. */
export const missingEnv = (
	analysis: Pick<ComposeAnalysis, "env">,
	envText: string,
): ComposeEnvVar[] => {
	const set = parseEnvText(envText);
	const provided = new Set<string>(DOKPLOY_PROVIDED_ENV);
	return analysis.env.filter((v) => !set.has(v.key) && !provided.has(v.key));
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const asStrings = (value: unknown): string[] => {
	if (typeof value === "string") return [value];
	if (Array.isArray(value))
		return value.filter((v): v is string => typeof v === "string");
	return [];
};

const walkStrings = (node: unknown, visit: (text: string) => void) => {
	if (typeof node === "string") visit(node);
	else if (Array.isArray(node))
		for (const item of node) walkStrings(item, visit);
	else if (isRecord(node))
		for (const value of Object.values(node)) walkStrings(value, visit);
};

const toPort = (value: string | undefined) => {
	if (value === undefined || value === "") return undefined;
	const n = Number(value);
	return Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
};

const expandRange = (value: string): number[] => {
	const [start, end] = value.split("-");
	const a = toPort(start);
	if (a === undefined) return [];
	const b = end === undefined ? a : toPort(end);
	if (b === undefined || b < a) return [a];
	const out: number[] = [];
	for (let p = a; p <= b && out.length < 16; p++) out.push(p);
	return out;
};

const parseShortPort = (raw: string): ComposePort[] => {
	let text = interpolate(raw.trim());
	let protocol: ComposeProtocol = "tcp";
	const slash = text.lastIndexOf("/");
	if (slash >= 0) {
		protocol = text.slice(slash + 1).toLowerCase() === "udp" ? "udp" : "tcp";
		text = text.slice(0, slash);
	}
	let hostIp: string | undefined;
	if (text.startsWith("[")) {
		const close = text.indexOf("]");
		hostIp = text.slice(1, close);
		text = text.slice(close + 2);
	}
	const parts = text.split(":");
	let host: string | undefined;
	let container: string | undefined;
	if (parts.length === 1) container = parts[0];
	else if (parts.length === 2) [host, container] = parts;
	else {
		hostIp = parts.slice(0, -2).join(":");
		host = parts[parts.length - 2];
		container = parts[parts.length - 1];
	}
	const containers = expandRange(container ?? "");
	const hosts = host ? expandRange(host) : [];
	return containers.map((c, index) => ({
		...(hosts.length ? { host: hosts[Math.min(index, hosts.length - 1)] } : {}),
		...(hostIp ? { hostIp } : {}),
		container: c,
		protocol,
	}));
};

const parsePorts = (value: unknown): ComposePort[] => {
	if (!Array.isArray(value)) return [];
	const ports: ComposePort[] = [];
	for (const entry of value) {
		if (typeof entry === "number") {
			if (toPort(String(entry)))
				ports.push({ container: entry, protocol: "tcp" });
		} else if (typeof entry === "string") {
			ports.push(...parseShortPort(entry));
		} else if (isRecord(entry)) {
			const container = toPort(interpolate(String(entry.target ?? "")));
			if (!container) continue;
			const published =
				entry.published === undefined
					? []
					: expandRange(interpolate(String(entry.published)));
			ports.push({
				...(published[0] ? { host: published[0] } : {}),
				...(typeof entry.host_ip === "string" ? { hostIp: entry.host_ip } : {}),
				container,
				protocol: entry.protocol === "udp" ? "udp" : "tcp",
			});
		}
	}
	return ports;
};

const parseExpose = (value: unknown): number[] => {
	if (!Array.isArray(value)) return [];
	const out: number[] = [];
	for (const entry of value) {
		const text = interpolate(String(entry)).split("/")[0] ?? "";
		out.push(...expandRange(text));
	}
	return out;
};

const isPathSource = (source: string) =>
	source.startsWith(".") || source.startsWith("/") || source.startsWith("~");

const parseVolumes = (value: unknown): ComposeVolume[] => {
	if (!Array.isArray(value)) return [];
	const out: ComposeVolume[] = [];
	for (const entry of value) {
		if (typeof entry === "string") {
			const parts = interpolate(entry).split(":");
			if (parts.length === 1) {
				out.push({
					type: "volume",
					target: parts[0] as string,
					readOnly: false,
				});
				continue;
			}
			const [source = "", target = "", mode = ""] = parts;
			out.push({
				type: isPathSource(source) ? "bind" : "volume",
				source,
				target,
				readOnly: mode.split(",").includes("ro"),
			});
		} else if (isRecord(entry)) {
			const type =
				entry.type === "bind" ||
				entry.type === "volume" ||
				entry.type === "tmpfs"
					? entry.type
					: "other";
			const source =
				typeof entry.source === "string"
					? interpolate(entry.source)
					: undefined;
			out.push({
				type,
				...(source ? { source } : {}),
				target: String(entry.target ?? ""),
				readOnly: entry.read_only === true,
			});
		}
	}
	return out;
};

const parseEnvironment = (value: unknown) => {
	const entries: { key: string; value?: string }[] = [];
	if (Array.isArray(value)) {
		for (const item of value) {
			if (typeof item !== "string") continue;
			const eq = item.indexOf("=");
			entries.push(
				eq < 0
					? { key: item.trim() }
					: { key: item.slice(0, eq).trim(), value: item.slice(eq + 1) },
			);
		}
	} else if (isRecord(value)) {
		for (const [key, v] of Object.entries(value)) {
			entries.push(
				v === null || v === undefined ? { key } : { key, value: String(v) },
			);
		}
	}
	return entries;
};

const parseEnvFiles = (value: unknown) => {
	const files: { path: string; required: boolean }[] = [];
	const items = Array.isArray(value)
		? value
		: value === undefined
			? []
			: [value];
	for (const item of items) {
		if (typeof item === "string") files.push({ path: item, required: true });
		else if (isRecord(item) && typeof item.path === "string")
			files.push({ path: item.path, required: item.required !== false });
	}
	return files;
};

const parseDependsOn = (value: unknown): string[] => {
	if (Array.isArray(value)) return asStrings(value);
	if (isRecord(value)) return Object.keys(value);
	return [];
};

const imageName = (image: string) => {
	const withoutDigest = image.split("@")[0] ?? image;
	const lastSlash = withoutDigest.lastIndexOf("/");
	const colon = withoutDigest.indexOf(":", lastSlash + 1);
	const repo = (
		colon >= 0 ? withoutDigest.slice(0, colon) : withoutDigest
	).toLowerCase();
	const parts = repo.split("/");
	const path =
		parts.length > 1 && /[.:]|^localhost$/.test(parts[0] as string)
			? parts.slice(1).join("/")
			: repo;
	return { path, last: parts[parts.length - 1] as string };
};

const KNOWN_HTTP: Record<string, number> = {
	nginx: 80,
	"nginx-unprivileged": 8080,
	openresty: 80,
	caddy: 80,
	httpd: 80,
	whoami: 80,
	wordpress: 80,
	ghost: 2368,
	grafana: 3000,
	gitea: 3000,
	forgejo: 3000,
	n8n: 5678,
	"uptime-kuma": 3001,
	adminer: 8080,
	phpmyadmin: 80,
	pgadmin4: 80,
	metabase: 3000,
	nextcloud: 80,
	"portainer-ce": 9000,
	umami: 3000,
	directus: 8055,
	"mongo-express": 8081,
	"redis-commander": 8081,
	redisinsight: 5540,
	jenkins: 8080,
	keycloak: 8080,
	mailpit: 8025,
	mailhog: 8025,
	excalidraw: 80,
	"code-server": 8080,
	filebrowser: 80,
	homepage: 3000,
	prometheus: 9090,
	kibana: 5601,
	nocodb: 8080,
	"graphql-engine": 8080,
	outline: 3000,
	"mattermost-team-edition": 8065,
	"vaultwarden/server": 80,
	"plausible/community-edition": 8000,
	"louislam/uptime-kuma": 3001,
};

const DATABASE_IMAGE =
	/^(postgres|postgresql|postgis|pgvector|timescaledb|pgbouncer|mysql|mysql-server|mariadb|percona|percona-server|mongo|mongodb|mongodb-community-server|redis|redis-stack-server|valkey|keydb|dragonfly|memcached|rabbitmq|elasticsearch|opensearch|clickhouse|clickhouse-server|cassandra|scylla|couchdb|influxdb|etcd|zookeeper|kafka|cp-kafka|cp-zookeeper|nats|mssql|mssql-server|cockroach|neo4j|minio|meilisearch|typesense|qdrant|weaviate|surrealdb|logstash|filebeat|fluentd|fluent-bit|minecraft-server|bedrock-server|dnscrypt-proxy|cloudflared|coredns|bind9|mosquitto|wireguard|openvpn|coturn)(-|$)/;

const DATABASE_SERVICE =
	/^(db|database|postgres|postgresql|mysql|mariadb|mongo|mongodb|redis|valkey|cache|queue|broker|rabbitmq|memcached|kafka|zookeeper)$/;

const HTTP_PORTS = [
	80, 8080, 3000, 8000, 5173, 4173, 4000, 5000, 8081, 3001, 8888, 9000, 4200,
	1337, 5678, 2368, 8055, 8501, 7860, 8787, 5050, 9090, 3333, 8090,
];

const NOT_HTTP_PORTS = new Set([
	22, 25, 53, 443, 465, 587, 993, 1433, 1521, 2181, 3306, 4222, 5432, 5672,
	6379, 6432, 7000, 7001, 8443, 9042, 9092, 9200, 9300, 11211, 15672, 27017,
	853, 1194, 1883, 3478, 5044, 5054, 8883, 9600, 19132, 25565, 27015, 51820,
]);

const knownHttpPort = (image: string | undefined) => {
	if (!image) return undefined;
	const { path, last } = imageName(image);
	return KNOWN_HTTP[path] ?? KNOWN_HTTP[last];
};

const guessHttp = (
	name: string,
	image: string | undefined,
	ports: ComposePort[],
	expose: number[],
	environment: { key: string; value?: string }[],
	networkMode: string | undefined,
): ComposeHttpGuess | null => {
	if (networkMode) return null;
	const known = knownHttpPort(image);
	if (known === undefined) {
		if (image && DATABASE_IMAGE.test(imageName(image).last)) return null;
		if (DATABASE_SERVICE.test(name.toLowerCase())) return null;
	}
	const candidates = [
		...new Set([
			...ports.filter((p) => p.protocol === "tcp").map((p) => p.container),
			...expose,
		]),
	];
	const portEnv = environment.find((e) => e.key === "PORT")?.value;
	const fromEnv =
		portEnv === undefined ? undefined : toPort(interpolate(portEnv));
	if (fromEnv && (!candidates.length || candidates.includes(fromEnv))) {
		return { port: fromEnv, reason: `PORT is set to ${fromEnv}` };
	}
	if (known && (!candidates.length || candidates.includes(known))) {
		return {
			port: known,
			reason: `${imageName(image as string).last} listens on ${known}`,
		};
	}
	const common = HTTP_PORTS.find((p) => candidates.includes(p));
	if (common)
		return { port: common, reason: `port ${common} is a usual web port` };
	const other = candidates.find((p) => !NOT_HTTP_PORTS.has(p));
	if (other)
		return { port: other, reason: `the only port it lists is ${other}` };
	return null;
};

const outsideRepo = (context: string, composePath: string | undefined) => {
	if (/^[a-z]+:\/\/|^git@|\.git(#|$)/i.test(context)) return false;
	if (context.startsWith("/") || context.startsWith("~")) return true;
	const composeDir = posix.dirname(
		posix.normalize(composePath ?? "docker-compose.yml"),
	);
	const joined = posix.normalize(posix.join(composeDir, context));
	return joined === ".." || joined.startsWith("../");
};

const DOKPLOY_FILES_DIR = /^\.\.\/files(\/|$)/;

const serviceWarnings = (
	service: ComposeServiceInfo,
	raw: Record<string, unknown>,
	options: AnalyzeComposeOptions,
	envFiles: { path: string; required: boolean }[],
): ComposeWarning[] => {
	const name = service.name;
	const warnings: ComposeWarning[] = [];
	const hostPorts = [
		...new Set(service.ports.flatMap((p) => (p.host ? [p.host] : []))),
	];
	for (const host of hostPorts) {
		let message: string;
		if (host === 80 || host === 443) {
			message = `${name} binds host port ${host}, which Traefik already uses. Remove the ports line and add a domain instead.`;
		} else if (service.httpGuess) {
			message = `${name} publishes port ${host} on the server. A domain works without it, and a fixed host port fails if another app already uses ${host}.`;
		} else {
			message = `${name} publishes port ${host} on the server, so the deploy fails if anything else uses it. Remove the ports line unless you need it from outside.`;
		}
		warnings.push({ service: name, kind: "host-port", message });
	}
	if (service.containerName) {
		warnings.push({
			service: name,
			kind: "container-name",
			message: `${name} sets container_name "${service.containerName}". A fixed name clashes with any other deploy of this file and stops Compose from scaling it; remove the line.`,
		});
	}
	for (const volume of service.volumes) {
		if (volume.type !== "bind" || !volume.source) continue;
		const source = volume.source;
		if (source.endsWith("docker.sock")) {
			warnings.push({
				service: name,
				kind: "bind-mount",
				message: `${name} mounts the Docker socket, which gives it full control of the server.`,
			});
		} else if (source.startsWith(".")) {
			if (volume.readOnly || DOKPLOY_FILES_DIR.test(source)) continue;
			const leaf = posix.basename(source) || "data";
			warnings.push({
				service: name,
				kind: "bind-mount",
				message: `${name} mounts ${source} from the repository folder. Dokploy fetches a fresh copy on each deploy, so anything written there is lost; use a named volume or ../files/${leaf}.`,
			});
		} else {
			warnings.push({
				service: name,
				kind: "bind-mount",
				message: `${name} mounts ${source} from the server, so that path has to exist on the server it deploys to.`,
			});
		}
	}
	if (raw.privileged === true) {
		warnings.push({
			service: name,
			kind: "privileged",
			message: `${name} runs privileged, with full access to the server's devices and kernel.`,
		});
	}
	if (service.networkMode === "host") {
		warnings.push({
			service: name,
			kind: "network-mode-host",
			message: `${name} uses the server's network directly, so Traefik can't route a domain to it and every port it opens must be free on the server.`,
		});
	}
	if (
		service.build &&
		outsideRepo(service.build.context, options.composePath)
	) {
		warnings.push({
			service: name,
			kind: "build-context-outside",
			message: `${name} builds from ${service.build.context}, outside the repository. Dokploy only fetches the repository, so the build can't find it.`,
		});
	}
	if (options.files) {
		const present = new Set(options.files.map((f) => posix.normalize(f)));
		for (const file of envFiles) {
			const path = posix.normalize(file.path);
			if (!file.required || path === ".env" || present.has(path)) continue;
			warnings.push({
				service: name,
				kind: "env-file-missing",
				message: `${name} reads env_file ${file.path}, which isn't in the repository. Dokploy writes your variables to .env next to the Compose file; point env_file there or commit the file.`,
			});
		}
	}
	return warnings;
};

const parseBuild = (value: unknown) => {
	if (typeof value === "string")
		return { context: interpolate(value), dockerfile: "Dockerfile" };
	if (isRecord(value)) {
		return {
			context:
				typeof value.context === "string" ? interpolate(value.context) : ".",
			dockerfile:
				typeof value.dockerfile === "string"
					? interpolate(value.dockerfile)
					: typeof value.dockerfile_inline === "string"
						? "(inline)"
						: "Dockerfile",
		};
	}
	return undefined;
};

const parseInclude = (value: unknown): string[] => {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	for (const item of value) {
		if (typeof item === "string") out.push(item);
		else if (isRecord(item)) out.push(...asStrings(item.path));
	}
	return out;
};

const emptyAnalysis = (error: string | null): ComposeAnalysis => ({
	services: [],
	env: [],
	warnings: [],
	suggestedDomains: [],
	include: [],
	error,
});

/**
 * Reads a Compose file to help set it up: services, the env it needs, an
 * HTTP port to put a domain on, and things that break on a shared server.
 * Never rewrites the file.
 */
export const analyzeCompose = (
	yamlText: string,
	options: AnalyzeComposeOptions = {},
): ComposeAnalysis => {
	let doc: unknown;
	try {
		doc = parse(yamlText, { maxAliasCount: 10000, merge: true });
	} catch (err) {
		return emptyAnalysis(err instanceof Error ? err.message : String(err));
	}
	if (!isRecord(doc)) return emptyAnalysis("The Compose file is empty.");
	const rawServices = isRecord(doc.services) ? doc.services : {};

	const services: ComposeServiceInfo[] = [];
	const warnings: ComposeWarning[] = [];
	const env = new Map<string, ComposeEnvVar>();
	let usesDotEnvFile = false;

	const addEnv = (
		key: string,
		from: ComposeEnvSource,
		required: boolean,
		fallback: string | undefined,
		service?: string,
	) => {
		const current = env.get(key);
		if (!current) {
			env.set(key, {
				key,
				required,
				...(fallback !== undefined ? { default: fallback } : {}),
				from,
				services: service ? [service] : [],
			});
			return;
		}
		current.required = current.required || required;
		if (current.default === undefined && fallback !== undefined)
			current.default = fallback;
		if (service && !current.services.includes(service))
			current.services.push(service);
	};

	for (const [name, value] of Object.entries(rawServices)) {
		const raw = isRecord(value) ? value : {};
		const refs: ComposeInterpolation[] = [];
		walkStrings(raw, (text) => refs.push(...findInterpolations(text)));
		const environment = parseEnvironment(raw.environment);
		for (const entry of environment) {
			if (entry.value === undefined)
				refs.push({ name: entry.key, required: true });
		}
		for (const ref of refs)
			addEnv(ref.name, "${}", ref.required, ref.default, name);

		const envFiles = parseEnvFiles(raw.env_file);
		if (envFiles.some((f) => posix.normalize(f.path) === ".env"))
			usesDotEnvFile = true;

		const image =
			typeof raw.image === "string" ? interpolate(raw.image) : undefined;
		const build = parseBuild(raw.build);
		const ports = parsePorts(raw.ports);
		const expose = parseExpose(raw.expose);
		const networkMode =
			typeof raw.network_mode === "string" ? raw.network_mode : undefined;
		const ext = isRecord(raw.extends)
			? typeof raw.extends.service === "string"
				? {
						service: raw.extends.service,
						...(typeof raw.extends.file === "string"
							? { file: raw.extends.file }
							: {}),
					}
				: undefined
			: typeof raw.extends === "string"
				? { service: raw.extends }
				: undefined;

		const service: ComposeServiceInfo = {
			name,
			...(image ? { image } : {}),
			...(build ? { build } : {}),
			ports,
			expose,
			httpGuess: guessHttp(
				name,
				image,
				ports,
				expose,
				environment,
				networkMode,
			),
			envRefs: [...new Set(refs.map((r) => r.name))],
			...(envFiles.length ? { envFile: envFiles.map((f) => f.path) } : {}),
			dependsOn: parseDependsOn(raw.depends_on),
			volumes: parseVolumes(raw.volumes),
			...(typeof raw.container_name === "string"
				? { containerName: raw.container_name }
				: {}),
			profiles: asStrings(raw.profiles),
			...(networkMode ? { networkMode } : {}),
			...(ext ? { extends: ext } : {}),
		};
		services.push(service);
		warnings.push(...serviceWarnings(service, raw, options, envFiles));
	}

	const topLevel = { ...doc };
	delete topLevel.services;
	walkStrings(topLevel, (text) => {
		for (const ref of findInterpolations(text))
			addEnv(ref.name, "${}", ref.required, ref.default);
	});

	if (options.envExample) {
		const consumers = services
			.filter((s) => s.envFile?.some((f) => posix.normalize(f) === ".env"))
			.map((s) => s.name);
		for (const [key, value] of parseEnvText(options.envExample)) {
			const existing = env.get(key);
			if (existing) {
				if (existing.default === undefined && value !== "") {
					existing.default = value;
					existing.required = false;
				}
				continue;
			}
			env.set(key, {
				key,
				required: usesDotEnvFile && value === "",
				...(value !== "" ? { default: value } : {}),
				from: usesDotEnvFile ? "env_file" : ".env.example",
				services: usesDotEnvFile ? consumers : [],
			});
		}
	}

	const suggestedDomains = services
		.filter((s) => s.httpGuess && s.profiles.length === 0)
		.map((s) => ({
			service: s.name,
			port: (s.httpGuess as ComposeHttpGuess).port,
		}));

	return {
		services,
		env: [...env.values()],
		warnings,
		suggestedDomains,
		include: parseInclude(doc.include),
		error: null,
	};
};
