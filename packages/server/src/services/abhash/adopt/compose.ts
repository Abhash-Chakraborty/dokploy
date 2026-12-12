import { posix } from "node:path";
import { parse, stringify } from "yaml";
import type { ContainerInfo } from "./inspect";

type Doc = Record<string, unknown>;

const isObject = (value: unknown): value is Doc =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isRelativePath = (value: string) =>
	value === "." || value === ".." || /^\.\.?\//.test(value);

export type ComposeAdoptContext = {
	project: string;
	workingDir: string | null;
	/** compose volume key -> the volume's real name, from its compose labels. */
	labelledVolumes: ReadonlyMap<string, string>;
	/** Every volume name that exists on the server. */
	existingVolumes: ReadonlySet<string>;
};

export type ComposeAdoptResult = {
	content: string;
	reusedVolumes: { key: string; name: string }[];
	notes: string[];
};

// A short volume entry is a path only with a ./ or ../ prefix (otherwise it
// names a volume); build contexts, env files and long-syntax sources are paths
// whenever they are not absolute.
const resolveFrom = (workingDir: string | null, value: string) =>
	workingDir && isRelativePath(value)
		? posix.resolve(workingDir, value)
		: value;

const resolvePath = (workingDir: string | null, value: string) =>
	workingDir &&
	value &&
	!value.startsWith("/") &&
	!value.startsWith("~") &&
	!value.includes("$") &&
	!/^[a-z][a-z0-9+.-]*:\/\//i.test(value) &&
	!value.startsWith("git@")
		? posix.resolve(workingDir, value)
		: value;

const rewriteServiceVolume = (
	workingDir: string | null,
	entry: unknown,
): unknown => {
	if (typeof entry === "string") {
		const [source, ...rest] = entry.split(":");
		if (source && rest.length > 0 && isRelativePath(source)) {
			return [resolveFrom(workingDir, source), ...rest].join(":");
		}
		return entry;
	}
	if (
		isObject(entry) &&
		entry.type === "bind" &&
		typeof entry.source === "string"
	) {
		return { ...entry, source: resolvePath(workingDir, entry.source) };
	}
	return entry;
};

const rewriteBuild = (workingDir: string | null, build: unknown): unknown => {
	if (typeof build === "string") return resolvePath(workingDir, build);
	if (isObject(build) && typeof build.context === "string") {
		return { ...build, context: resolvePath(workingDir, build.context) };
	}
	return build;
};

const rewriteEnvFile = (
	workingDir: string | null,
	envFile: unknown,
): unknown => {
	if (typeof envFile === "string") return resolvePath(workingDir, envFile);
	if (Array.isArray(envFile)) {
		return envFile.map((entry) =>
			typeof entry === "string"
				? resolvePath(workingDir, entry)
				: isObject(entry) && typeof entry.path === "string"
					? { ...entry, path: resolvePath(workingDir, entry.path) }
					: entry,
		);
	}
	return envFile;
};

/**
 * Points an existing compose file at what the hand-started project already
 * uses: named volumes become external volumes with their real names, so the
 * Dokploy copy (which runs under a new project name) mounts the same data, and
 * relative paths resolve against the original working directory, since
 * Dokploy runs the file from its own folder.
 */
export const adoptComposeFile = (
	source: string,
	context: ComposeAdoptContext,
): ComposeAdoptResult => {
	const parsed = parse(source) as unknown;
	if (!isObject(parsed) || !isObject(parsed.services)) {
		throw new Error("The compose file has no services");
	}
	const doc: Doc = { ...parsed };
	const notes: string[] = [];
	const reusedVolumes: { key: string; name: string }[] = [];
	const { workingDir } = context;

	delete doc.version;
	if ("name" in doc) delete doc.name;

	const services: Doc = {};
	for (const [serviceName, rawService] of Object.entries(doc.services as Doc)) {
		if (!isObject(rawService)) {
			services[serviceName] = rawService;
			continue;
		}
		const service: Doc = { ...rawService };
		if ("container_name" in service) {
			notes.push(
				`Removed container_name from ${serviceName}: the stopped original keeps that name.`,
			);
			delete service.container_name;
		}
		if (Array.isArray(service.volumes)) {
			service.volumes = service.volumes.map((entry) =>
				rewriteServiceVolume(workingDir, entry),
			);
		}
		if ("build" in service)
			service.build = rewriteBuild(workingDir, service.build);
		if ("env_file" in service) {
			service.env_file = rewriteEnvFile(workingDir, service.env_file);
		}
		services[serviceName] = service;
	}
	doc.services = services;

	if (isObject(doc.volumes)) {
		const volumes: Doc = {};
		for (const [key, rawDefinition] of Object.entries(doc.volumes)) {
			const definition = isObject(rawDefinition) ? rawDefinition : {};
			if (definition.external) {
				volumes[key] = rawDefinition;
				continue;
			}
			const name =
				context.labelledVolumes.get(key) ??
				(typeof definition.name === "string"
					? definition.name
					: `${context.project}_${key}`);
			if (context.existingVolumes.has(name)) {
				volumes[key] = { external: true, name };
				reusedVolumes.push({ key, name });
			} else {
				volumes[key] = rawDefinition;
				notes.push(
					`Volume ${key} does not exist yet, so Dokploy creates a new one.`,
				);
			}
		}
		doc.volumes = volumes;
	}

	for (const section of ["configs", "secrets"] as const) {
		const entries = doc[section];
		if (!isObject(entries)) continue;
		const rewritten: Doc = {};
		for (const [key, entry] of Object.entries(entries)) {
			rewritten[key] =
				isObject(entry) && typeof entry.file === "string"
					? { ...entry, file: resolvePath(workingDir, entry.file) }
					: entry;
		}
		doc[section] = rewritten;
	}

	return { content: stringify(doc), reusedVolumes, notes };
};

const shellArgs = (value: string[] | null) =>
	value && value.length > 0 ? value : undefined;

const envPairs = (env: string[]) =>
	env.map((entry) => {
		const at = entry.indexOf("=");
		return at === -1
			? ([entry, ""] as const)
			: ([entry.slice(0, at), entry.slice(at + 1)] as const);
	});

const envVarName = (value: string) =>
	value.toUpperCase().replace(/[^A-Z0-9_]/g, "_");

/**
 * A compose file rebuilt from the running containers, for projects whose
 * original file is gone. Env values go to the service's env (stored
 * encrypted) and the file only references them. Volumes are written as
 * top-level named volumes so adoptComposeFile turns them into the existing
 * ones.
 */
export const composeFromContainers = (
	project: string,
	containers: ContainerInfo[],
	imageEnv: ReadonlyMap<string, string[]> = new Map(),
): { content: string; env: string } => {
	const services: Doc = {};
	const volumes: Doc = {};
	const own = containers.map((container) => {
		const base = new Set(imageEnv.get(container.imageId) ?? []);
		return envPairs(container.env.filter((entry) => !base.has(entry)));
	});
	const valuesByKey = new Map<string, Set<string>>();
	for (const pairs of own) {
		for (const [key, value] of pairs) {
			const values = valuesByKey.get(key) ?? new Set<string>();
			values.add(value);
			valuesByKey.set(key, values);
		}
	}
	const envLines = new Map<string, string>();

	containers.forEach((container, index) => {
		const serviceName = container.composeService ?? container.name;
		const volumeEntries: string[] = [];
		for (const mount of container.mounts) {
			const suffix = mount.readOnly ? ":ro" : "";
			if (mount.type === "bind") {
				volumeEntries.push(`${mount.source}:${mount.destination}${suffix}`);
			} else if (mount.type === "volume" && mount.name && !mount.anonymous) {
				const prefix = `${project}_`;
				const key = mount.name.startsWith(prefix)
					? mount.name.slice(prefix.length)
					: mount.name;
				volumes[key] = { name: mount.name };
				volumeEntries.push(`${key}:${mount.destination}${suffix}`);
			}
		}
		const service: Doc = { image: container.image };
		const entrypoint = shellArgs(container.entrypoint);
		const command = shellArgs(container.cmd);
		if (entrypoint) service.entrypoint = entrypoint;
		if (command) service.command = command;
		const pairs = own[index] ?? [];
		if (pairs.length > 0) {
			const environment: Doc = {};
			for (const [key, value] of pairs) {
				// Two services with different values for one key need two variables.
				const variable =
					(valuesByKey.get(key)?.size ?? 0) > 1
						? envVarName(`${serviceName}_${key}`)
						: envVarName(key);
				envLines.set(variable, value);
				environment[key] = `\${${variable}}`;
			}
			service.environment = environment;
		}
		if (container.ports.length > 0) {
			service.ports = container.ports.map(
				(port) =>
					`${port.hostIp && port.hostIp !== "0.0.0.0" && port.hostIp !== "::" ? `${port.hostIp}:` : ""}${port.hostPort}:${port.containerPort}${port.protocol === "udp" ? "/udp" : ""}`,
			);
		}
		if (volumeEntries.length > 0) service.volumes = volumeEntries;
		if (container.restartPolicy.name !== "no") {
			service.restart =
				container.restartPolicy.name === "on-failure" &&
				container.restartPolicy.maxRetries > 0
					? `on-failure:${container.restartPolicy.maxRetries}`
					: container.restartPolicy.name;
		}
		services[serviceName] = service;
	});
	const doc: Doc = { services };
	if (Object.keys(volumes).length > 0) doc.volumes = volumes;
	return {
		content: stringify(doc),
		env: [...envLines.entries()]
			.map(([key, value]) => `${key}=${value}`)
			.join("\n"),
	};
};
