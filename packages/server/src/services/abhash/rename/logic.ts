import { cleanAppName } from "../../../db/schema/utils";

export type RenameServiceType =
	| "application"
	| "compose"
	| "postgres"
	| "mysql"
	| "mariadb"
	| "mongo"
	| "redis"
	| "libsql";

export const DATABASE_TYPES: RenameServiceType[] = [
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
	"libsql",
];

/** Swarm service, compose project and DNS label rules in one: lowercase, 63 characters. */
const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export class RenameError extends Error {}

/** The cleaned new name, or an error saying why it can't be used. */
export const checkNewName = (current: string, requested: string): string => {
	const next = cleanAppName(requested) ?? "";
	if (!next) throw new RenameError("The new app name can't be empty");
	if (next === current) {
		throw new RenameError("The new app name is the same as the current one");
	}
	if (!NAME_PATTERN.test(next)) {
		throw new RenameError(
			"Use up to 63 lowercase letters, digits, hyphens and underscores, starting with a letter or digit",
		);
	}
	return next;
};

/**
 * The name a volume gets after the rename, or null when it keeps its name.
 * Dokploy names a database's data volume `<app>-data`, compose names project
 * volumes `<app>_<volume>`; volumes the user named freely stay as they are.
 */
export const renamedVolume = (
	volume: string,
	from: string,
	to: string,
): string | null => {
	if (volume === from) return to;
	for (const sep of ["-", "_"]) {
		if (volume.startsWith(`${from}${sep}`)) {
			return `${to}${volume.slice(from.length)}`;
		}
	}
	return null;
};

const escapeRegExp = (value: string) =>
	value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Matches the old name where another service would use it as a host: alone,
 * or followed by a port, a path, or a compose suffix such as `-api-1`.
 */
const namePattern = (name: string, flags = "") =>
	new RegExp(
		`(^|[^A-Za-z0-9_.-])${escapeRegExp(name)}(?![A-Za-z0-9_.])`,
		flags,
	);

const envKey = (line: string) => {
	const eq = line.indexOf("=");
	if (eq <= 0) return null;
	return line
		.slice(0, eq)
		.replace(/^\s*export\s+/, "")
		.trim();
};

/** Env keys whose value names the service by its old app name. */
export const findNameReferences = (
	env: string | null | undefined,
	name: string,
): string[] => {
	if (!env) return [];
	const pattern = namePattern(name);
	const keys: string[] = [];
	for (const line of env.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const key = envKey(trimmed);
		if (!key) continue;
		if (pattern.test(trimmed.slice(trimmed.indexOf("=") + 1))) keys.push(key);
	}
	return [...new Set(keys)];
};

/** Replaces the old name in the values of the given keys only; ports and suffixes stay. */
export const rewriteNameReferences = (
	env: string,
	keys: string[],
	from: string,
	to: string,
): string => {
	const wanted = new Set(keys);
	const pattern = namePattern(from, "g");
	return env
		.split("\n")
		.map((line) => {
			const key = envKey(line);
			if (!key || !wanted.has(key)) return line;
			const eq = line.indexOf("=");
			return (
				line.slice(0, eq + 1) +
				line
					.slice(eq + 1)
					.replace(pattern, (_m, lead: string) => `${lead}${to}`)
			);
		})
		.join("\n");
};

/**
 * An application's Traefik file names its routers, services and middlewares
 * after the app name, and points at http://<app>:<port>. Domains are written
 * again afterwards; this keeps anything edited by hand in the file.
 */
export const rewriteTraefikConfig = (
	config: string,
	from: string,
	to: string,
): string =>
	config.replace(
		new RegExp(`(^|[^A-Za-z0-9_.])${escapeRegExp(from)}(?=[-:])`, "gm"),
		(_m, lead: string) => `${lead}${to}`,
	);

export type PlannedVolume = {
	from: string;
	to: string | null;
	sizeBytes: number | null;
};

export type PlannedReference = {
	serviceType: "application" | "compose";
	serviceId: string;
	name: string;
	keys: string[];
};

export type RenamePlanInput = {
	serviceType: RenameServiceType;
	from: string;
	to: string;
	volumes: PlannedVolume[];
	references: PlannedReference[];
	/** Vault secrets and shared env whose values name the service; reported, never changed. */
	manualReferences: string[];
	/** Applications only: the image can be tagged under the new name instead of rebuilt. */
	reuseImage: boolean;
	domains: number;
	/** Applications only: stop the old service first (volumes to copy or published ports). */
	stopFirst: boolean;
};

export type RenamePlan = {
	from: string;
	to: string;
	steps: string[];
	downtime: string;
	warnings: string[];
	volumes: PlannedVolume[];
	references: PlannedReference[];
	manualReferences: string[];
	keepsAlias: boolean;
};

const formatBytes = (bytes: number | null) => {
	if (bytes === null) return "size unknown";
	const mib = bytes / (1024 * 1024);
	if (mib < 1) return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
	if (mib < 1024) return `${mib.toFixed(1)} MiB`;
	return `${(mib / 1024).toFixed(2)} GiB`;
};

/** What a rename will do, in order, for the confirm dialog and the API. */
export const buildRenamePlan = (input: RenamePlanInput): RenamePlan => {
	const { serviceType, from, to } = input;
	const isDatabase = DATABASE_TYPES.includes(serviceType);
	const moving = input.volumes.filter((v) => v.to !== null);
	const kept = input.volumes.filter((v) => v.to === null);
	const steps: string[] = [];
	const warnings: string[] = [];

	if (serviceType === "compose") {
		steps.push(`Stop the stack (docker compose -p ${from} down, volumes kept)`);
	} else if (isDatabase || input.stopFirst) {
		steps.push(`Stop the Swarm service ${from}`);
	} else if (input.reuseImage) {
		steps.push(`Tag the running image as ${to}:latest`);
	}
	if (serviceType === "application" && input.stopFirst && input.reuseImage) {
		steps.push(`Tag the image as ${to}:latest`);
	}
	for (const volume of moving) {
		steps.push(
			`Copy volume ${volume.from} to ${volume.to} (${formatBytes(volume.sizeBytes)}) and check file count and size`,
		);
	}
	steps.push(
		serviceType === "compose"
			? `Move /etc/dokploy/compose/${from} to ${to}`
			: `Move /etc/dokploy/applications/${from} to ${to}`,
	);
	steps.push(
		`Save ${to} as the app name, with renamed mounts and volume backups`,
	);
	if (serviceType === "application") {
		steps.push(
			input.reuseImage
				? `Start the Swarm service ${to} from the existing image`
				: `Deploy ${to} (a full build: the image lives in a registry under the old name)`,
		);
		if (input.domains > 0) {
			steps.push(
				`Write the Traefik file ${to}.yml for ${input.domains} domain(s), then remove ${from}.yml`,
			);
		}
		steps.push(
			input.stopFirst
				? `Remove the stopped Swarm service ${from} before ${to} starts`
				: `Remove the Swarm service ${from} once ${to} runs`,
		);
	} else if (serviceType === "compose") {
		steps.push(
			`Deploy the stack as ${to} (domain labels are written with the new name)`,
		);
	} else {
		steps.push(`Deploy the database as ${to}`);
		steps.push(`Remove the stopped Swarm service ${from}`);
	}
	if (input.references.length > 0) {
		steps.push(
			`Point ${input.references.length} service(s) at ${to} and redeploy them: ${input.references.map((r) => `${r.name} (${r.keys.join(", ")})`).join("; ")}`,
		);
	}

	const keepsAlias = serviceType !== "compose";
	if (keepsAlias) {
		steps.push(
			`Keep ${from} as a network alias, so anything still using the old host keeps working`,
		);
		warnings.push(
			`The alias sits in Advanced > Swarm settings > Network. Remove it once nothing uses ${from}; while it is set, network changes elsewhere in the settings don't apply.`,
		);
	} else if (input.references.length === 0) {
		warnings.push(
			`Other services reach compose containers by name (${from}-<service>-1). Nothing in Dokploy refers to them, but check code and config outside Dokploy.`,
		);
	}
	if (input.manualReferences.length > 0) {
		warnings.push(
			`These still name ${from} and are not changed: ${input.manualReferences.join(", ")}. Update them yourself${keepsAlias ? " before removing the alias" : ""}.`,
		);
	}
	if (moving.length > 0) {
		warnings.push(
			`The old volumes stay on the server after the copy: ${moving.map((v) => v.from).join(", ")}. Delete them once the service runs well under the new name.`,
		);
	}
	if (kept.length > 0) {
		warnings.push(
			`Volumes that keep their name: ${kept.map((v) => v.from).join(", ")}.`,
		);
	}
	warnings.push(
		"Deployment logs, metrics and container names from before the rename stay under the old name.",
	);

	let downtime: string;
	if (serviceType === "compose") {
		downtime = `From the stop until the stack is up again: the volume copy${moving.length ? ` (${formatBytes(sum(moving))})` : ""} plus pulling or building the images.`;
	} else if (isDatabase || input.stopFirst) {
		const copy = moving.length
			? `the volume copy (${formatBytes(sum(moving))}) plus `
			: "";
		downtime = `From the stop until ${to} is up: ${copy}the start.`;
	} else if (input.reuseImage) {
		downtime = "None expected: the new service starts before the old one goes.";
	} else {
		downtime = "None expected, but the rename waits for a full build first.";
	}

	return {
		from,
		to,
		steps,
		downtime,
		warnings,
		volumes: input.volumes,
		references: input.references,
		manualReferences: input.manualReferences,
		keepsAlias,
	};
};

const sum = (volumes: PlannedVolume[]) =>
	volumes.reduce<number | null>(
		(total, v) =>
			total === null || v.sizeBytes === null ? null : total + v.sizeBytes,
		0,
	);

/** Adds the old name as an alias on every network the service joins. */
export const withAlias = (
	networks: { Target?: string; Aliases?: string[]; DriverOpts?: unknown }[],
	alias: string,
) =>
	networks.map((network) => ({
		...network,
		Aliases: [...new Set([...(network.Aliases ?? []), alias])],
	}));
