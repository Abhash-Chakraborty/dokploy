import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import { docker, paths } from "@dokploy/server/constants";
import { isEncrypted } from "@dokploy/server/lib/encryption";
import type { Compose } from "@dokploy/server/services/compose";
import type { ContainerInfo, ResourceRequirements } from "dockerode";
import { parse } from "dotenv";
import { quote } from "shell-quote";
import {
	buildCachePrune,
	type CleanupPolicy,
	safeImagePrune,
} from "../../services/abhash/cleanup/smart-prune";
import {
	type CleanupSteps,
	dockerStepScripts,
	getCleanupSteps,
	stoppedContainersScript,
	UNUSED_VOLUMES_SCRIPT,
} from "../../services/abhash/cleanup/steps";
import { currentLogLimits } from "../../services/abhash/upkeep/log-limits";
import { serviceLogDriver } from "../../services/abhash/upkeep/logic";
import type { ApplicationNested } from "../builders";
import type { LibsqlNested } from "../databases/libsql";
import type { MariadbNested } from "../databases/mariadb";
import type { MongoNested } from "../databases/mongo";
import type { MysqlNested } from "../databases/mysql";
import type { PostgresNested } from "../databases/postgres";
import type { RedisNested } from "../databases/redis";
import { execAsync, execAsyncRemote } from "../process/execAsync";
import { spawnAsync } from "../process/spawnAsync";
import { getRemoteDocker } from "../servers/remote-docker";
import {
	dfBytes,
	dfSize,
	forgetDockerOutput,
	peekDockerOutput,
	type ScanResult,
	SYSTEM_DF_VERBOSE,
	sharedDockerOutput,
} from "./disk-usage-cache";
import { normalizeSwarmHealthCheck } from "./health-check";

interface RegistryAuth {
	username: string;
	password: string;
	registryUrl: string;
}

export const pullImage = async (
	dockerImage: string,
	onData?: (data: any) => void,
	authConfig?: Partial<RegistryAuth>,
): Promise<void> => {
	try {
		if (!dockerImage) {
			throw new Error("Docker image not found");
		}

		if (authConfig?.username && authConfig?.password) {
			await spawnAsync(
				"docker",
				[
					"login",
					authConfig.registryUrl || "",
					"-u",
					authConfig.username,
					"-p",
					authConfig.password,
				],
				onData,
			);
		}
		await spawnAsync("docker", ["pull", dockerImage], onData);
	} catch (error) {
		throw error;
	}
};

export const pullRemoteImage = async (
	dockerImage: string,
	serverId: string,
	onData?: (data: any) => void,
	authConfig?: Partial<RegistryAuth>,
): Promise<void> => {
	try {
		if (!dockerImage) {
			throw new Error("Docker image not found");
		}

		const remoteDocker = await getRemoteDocker(serverId);

		await new Promise((resolve, reject) => {
			remoteDocker.pull(
				dockerImage,
				{ authconfig: authConfig },
				(err, stream) => {
					if (err) {
						reject(err);
						return;
					}

					remoteDocker.modem.followProgress(
						stream as Readable,
						(err: Error | null, res) => {
							if (!err) {
								resolve(res);
							}
							if (err) {
								reject(err);
							}
						},
						(event) => {
							onData?.(event);
						},
					);
				},
			);
		});
	} catch (error) {
		throw error;
	}
};

export const containerExists = async (containerName: string) => {
	const container = docker.getContainer(containerName);
	try {
		await container.inspect();
		return true;
	} catch {
		return false;
	}
};

// Throws like startService: returning the error let callers mark a service
// stopped (and point-in-time recovery carry on) while it was still running.
export const stopService = async (appName: string) => {
	try {
		await execAsync(`docker service scale ${appName}=0 `);
	} catch (error) {
		console.error(error);
		throw error;
	}
};

export const stopServiceRemote = async (serverId: string, appName: string) => {
	try {
		await execAsyncRemote(serverId, `docker service scale ${appName}=0 `);
	} catch (error) {
		console.error(error);
		throw error;
	}
};

export const getContainerByName = (name: string): Promise<ContainerInfo> => {
	const opts = {
		limit: 1,
		filters: {
			name: [name],
		},
	};
	return new Promise((resolve, reject) => {
		docker.listContainers(opts, (err, containers) => {
			if (err) {
				reject(err);
			} else if (containers?.length === 0) {
				reject(new Error(`No container found with name: ${name}`));
			} else if (containers && containers?.length > 0 && containers[0]) {
				resolve(containers[0]);
			}
		});
	});
};

/**
 * Docker commands sent using this method are held in a hold when Docker is busy.
 *
 * https://github.com/Dokploy/dokploy/pull/3064
 */
export const dockerSafeExec = (exec: string) => `
CHECK_INTERVAL=10
MAX_WAIT=300
WAITED=0

echo "Preparing for execution..."

while true; do
    PROCESSES=$(ps -eo args | awk '$1 ~ /(^|\\/)docker$/')
    # Swarm pulls don't show up in ps (moby/moby#53321)
    PULLING=$(docker node ps self --filter desired-state=running --filter desired-state=ready --format '{{.CurrentState}}' 2>/dev/null | grep '^Preparing')

    if [ -z "$PROCESSES" ] && [ -z "$PULLING" ]; then
        echo "Docker is idle. Starting execution..."
        break
    fi

    if [ "$WAITED" -ge "$MAX_WAIT" ]; then
        echo "Docker still busy after \${MAX_WAIT}s, proceeding anyway." >&2
        break
    fi

    echo "Docker is busy. Will check again in $CHECK_INTERVAL seconds..."
    sleep $CHECK_INTERVAL
    WAITED=$((WAITED + CHECK_INTERVAL))
done

${exec}

echo "Execution completed."
`;

/**
 * Every command follows the server's cleanup steps (Servers > Cleanup). None
 * of them runs `docker container prune` or `docker system prune`: stopped
 * containers go one by one, so protected names and the keep label stay, and
 * Traefik is always among them.
 */
const commandsFor = (steps: CleanupSteps) => {
	const scripts = dockerStepScripts(steps);
	const pick = (step: string) =>
		scripts.find((entry) => entry.step === step)?.script ?? "";
	const policy: CleanupPolicy = {
		imageAgeHours: steps.imageAgeHours,
		buildCacheGb: steps.buildCacheGb,
		buildCacheAgeHours: steps.buildCacheAgeHours,
	};
	return {
		// A button someone pressed: it removes stopped containers even when the
		// nightly step is off, but never a protected one.
		containers: stoppedContainersScript(steps.protect),
		images: pick("images") || safeImagePrune(policy),
		// Anonymous volumes only; named ones hold data.
		volumes: UNUSED_VOLUMES_SCRIPT,
		builders: buildCachePrune(policy),
		// "Clean the system": only what this server's steps allow.
		system: [
			...scripts.map((entry) => entry.script),
			...(steps.containers ? ["docker network prune --force"] : []),
		].join("\n"),
	};
};

const loadCleanupCommands = async (serverId?: string) =>
	commandsFor(await getCleanupSteps(serverId ?? null));

export const cleanupContainers = async (serverId?: string) => {
	try {
		const command = (await loadCleanupCommands(serverId)).containers;

		if (serverId) {
			await execAsyncRemote(serverId, dockerSafeExec(command));
		} else {
			await execAsync(dockerSafeExec(command));
		}
	} catch (error) {
		console.error(error);

		throw error;
	} finally {
		forgetDockerOutput(serverId);
	}
};

export const cleanupImages = async (serverId?: string) => {
	try {
		const command = (await loadCleanupCommands(serverId)).images;

		if (serverId) {
			await execAsyncRemote(serverId, dockerSafeExec(command));
		} else await execAsync(dockerSafeExec(command));
	} catch (error) {
		console.error(error);

		throw error;
	} finally {
		forgetDockerOutput(serverId);
	}
};

export const cleanupVolumes = async (serverId?: string) => {
	try {
		const command = (await loadCleanupCommands(serverId)).volumes;

		if (serverId) {
			await execAsyncRemote(serverId, dockerSafeExec(command));
		} else {
			await execAsync(dockerSafeExec(command));
		}
	} catch (error) {
		console.error(error);

		throw error;
	} finally {
		forgetDockerOutput(serverId);
	}
};

export const cleanupBuilders = async (serverId?: string) => {
	try {
		const command = (await loadCleanupCommands(serverId)).builders;

		if (serverId) {
			await execAsyncRemote(serverId, dockerSafeExec(command));
		} else {
			await execAsync(dockerSafeExec(command));
		}
	} catch (error) {
		console.error(error);

		throw error;
	} finally {
		forgetDockerOutput(serverId);
	}
};

export const cleanupSystem = async (serverId?: string) => {
	try {
		const command = (await loadCleanupCommands(serverId)).system;

		if (serverId) {
			await execAsyncRemote(serverId, dockerSafeExec(command));
		} else {
			await execAsync(dockerSafeExec(command));
		}
	} catch (error) {
		console.error(error);

		throw error;
	} finally {
		forgetDockerOutput(serverId);
	}
};

export interface DockerDiskUsageItem {
	type: string;
	totalCount: number;
	active: number;
	size: string;
	reclaimable: string;
	sizeBytes: number;
}

export const parseSizeToBytes = (size: string): number => {
	const match = size.match(/^([\d.]+)\s*([KMGT]?B)$/i);
	if (!match) return 0;
	const value = Number.parseFloat(match[1] as string);
	const unit = (match[2] as string).toUpperCase();
	const multipliers: Record<string, number> = {
		B: 1,
		KB: 1024,
		MB: 1024 ** 2,
		GB: 1024 ** 3,
		TB: 1024 ** 4,
	};
	return value * (multipliers[unit] || 0);
};

type DfRow = Record<string, unknown>;
type VerboseDf = {
	Images?: DfRow[];
	Containers?: DfRow[];
	Volumes?: DfRow[];
	BuildCache?: DfRow[];
};

const count = (value: unknown) =>
	Number.parseInt(
		typeof value === "string" ? value : String(value ?? ""),
		10,
	) || 0;

const usageItem = (
	type: string,
	totalCount: number,
	active: number,
	sizeBytes: number,
	reclaimableBytes: number,
): DockerDiskUsageItem => ({
	type,
	totalCount,
	active,
	size: dfSize(sizeBytes),
	reclaimable:
		sizeBytes > 0
			? `${dfSize(reclaimableBytes)} (${Math.floor((reclaimableBytes * 100) / sizeBytes)}%)`
			: dfSize(reclaimableBytes),
	sizeBytes,
});

/**
 * The four totals of plain `docker system df`, worked out from the verbose
 * output so the panel runs one scan instead of two (each sizes every volume).
 * Counts follow the Docker CLI. Image size is approximate: the verbose output
 * has no layer total, so shared layers count once per distinct shared size.
 */
export const diskUsageFromVerbose = (stdout: string): DockerDiskUsageItem[] => {
	const df = JSON.parse(stdout.trim() || "{}") as VerboseDf;
	const images = df.Images ?? [];
	const containers = df.Containers ?? [];
	const volumes = df.Volumes ?? [];
	const cache = df.BuildCache ?? [];
	const sum = (rows: DfRow[], field: string) =>
		rows.reduce((total, row) => total + dfBytes(row[field]), 0);

	const imageBytes =
		sum(images, "UniqueSize") +
		[...new Set(images.map((image) => dfBytes(image.SharedSize)))].reduce(
			(total, bytes) => total + bytes,
			0,
		);
	const unusedImages = images.filter((image) => count(image.Containers) === 0);
	const stopped = containers.filter(
		(container) => String(container.State ?? "").toLowerCase() !== "running",
	);
	const unlinked = volumes.filter((volume) => count(volume.Links) === 0);
	const ownCache = cache.filter((entry) => entry.Shared !== "true");

	return [
		usageItem(
			"Images",
			images.length,
			images.length - unusedImages.length,
			imageBytes,
			sum(unusedImages, "UniqueSize"),
		),
		usageItem(
			"Containers",
			containers.length,
			containers.length - stopped.length,
			sum(containers, "Size"),
			sum(stopped, "Size"),
		),
		usageItem(
			"Local Volumes",
			volumes.length,
			volumes.length - unlinked.length,
			sum(volumes, "Size"),
			sum(unlinked, "Size"),
		),
		usageItem(
			"Build Cache",
			cache.length,
			cache.filter((entry) => entry.InUse === "true").length,
			sum(ownCache, "Size"),
			sum(
				ownCache.filter((entry) => entry.InUse !== "true"),
				"Size",
			),
		),
	];
};

export const getDockerDiskUsage = async (
	serverId?: string,
): Promise<DockerDiskUsageItem[]> =>
	diskUsageFromVerbose(await sharedDockerOutput(serverId, SYSTEM_DF_VERBOSE));

/** {@link getDockerDiskUsage} that answers at once with the last numbers while a scan runs. */
export const peekDockerDiskUsage = async (
	serverId?: string,
): Promise<ScanResult<DockerDiskUsageItem[]>> => {
	const peek = await peekDockerOutput(serverId, SYSTEM_DF_VERBOSE);
	return {
		data: peek.stdout === null ? null : diskUsageFromVerbose(peek.stdout),
		scanning: peek.scanning,
		updatedAt: peek.at,
	};
};

export interface DockerBuildCacheItem {
	id: string;
	type: string;
	description: string;
	size: string;
	sizeBytes: number;
	createdSince: string;
	lastUsedSince: string;
	usageCount: number;
	shared: boolean;
	inUse: boolean;
}

const buildCacheFromVerbose = (stdout: string): DockerBuildCacheItem[] => {
	const diskUsage = JSON.parse(stdout.trim() || "{}");
	return ((diskUsage?.BuildCache ?? []) as Record<string, string>[]).map(
		(entry) => ({
			id: entry.ID ?? "",
			type: entry.CacheType ?? "",
			description: entry.Description ?? "",
			size: entry.Size ?? "",
			sizeBytes: parseSizeToBytes(entry.Size ?? ""),
			createdSince: entry.CreatedSince ?? "",
			lastUsedSince: entry.LastUsedSince ?? "",
			usageCount: Number.parseInt(entry.UsageCount ?? "0", 10) || 0,
			shared: entry.Shared === "true",
			inUse: entry.InUse === "true",
		}),
	);
};

export const peekBuildCache = async (
	serverId?: string,
): Promise<ScanResult<DockerBuildCacheItem[]>> => {
	const peek = await peekDockerOutput(serverId, SYSTEM_DF_VERBOSE);
	return {
		data: peek.stdout === null ? null : buildCacheFromVerbose(peek.stdout),
		scanning: peek.scanning,
		updatedAt: peek.at,
	};
};

/**
 * The nightly and background cleanups: exactly the Docker steps this server
 * allows (Servers > Cleanup), in order. Volumes only when that step is on,
 * and then only anonymous ones.
 */
const enabledScripts = async (serverId?: string) =>
	dockerStepScripts(await getCleanupSteps(serverId ?? null));

export const cleanupAll = async (serverId?: string) => {
	for (const { step, script } of await enabledScripts(serverId)) {
		try {
			if (serverId) {
				await execAsyncRemote(serverId, dockerSafeExec(script));
			} else {
				await execAsync(dockerSafeExec(script));
			}
		} catch (error) {
			console.error(
				`Docker cleanup: "${step}" failed${serverId ? ` on server ${serverId}` : ""}`,
				error,
			);
		}
	}
	forgetDockerOutput(serverId);
};

export const cleanupAllBackground = async (serverId?: string) => {
	Promise.allSettled(
		(await enabledScripts(serverId)).map(async ({ script }) => {
			if (serverId) {
				await execAsyncRemote(serverId, dockerSafeExec(script));
			} else {
				await execAsync(dockerSafeExec(script));
			}
		}),
	)
		.then((results) => {
			forgetDockerOutput(serverId);
			const failed = results.filter((r) => r.status === "rejected");
			if (failed.length > 0) {
				console.error(`Docker cleanup: ${failed.length} operations failed`);
			} else {
				console.log("Docker cleanup completed successfully");
			}
		})
		.catch((error) => console.error("Error in cleanup:", error));

	return {
		status: "scheduled",
		message: "Docker cleanup has been initiated in the background",
	};
};

export const startService = async (appName: string) => {
	try {
		await execAsync(`docker service scale ${appName}=1 `);
	} catch (error) {
		console.error(error);
		throw error;
	}
};

export const startServiceRemote = async (serverId: string, appName: string) => {
	try {
		await execAsyncRemote(serverId, `docker service scale ${appName}=1 `);
	} catch (error) {
		console.error(error);
		throw error;
	}
};

export const removeService = async (
	appName: string,
	serverId?: string | null,
	_deleteVolumes = false,
) => {
	try {
		const command = `docker service rm ${appName}`;

		if (serverId) {
			await execAsyncRemote(serverId, command);
		} else {
			await execAsync(command);
		}
	} catch (error) {
		return error;
	}
};

export const prepareEnvironmentVariables = (
	serviceEnv: string | null,
	projectEnv?: string | null,
	environmentEnv?: string | null,
) => {
	for (const source of [serviceEnv, projectEnv, environmentEnv]) {
		if (source?.includes("${{vault.")) {
			throw new Error(
				"Unresolved vault reference: call withResolvedVaultRefs() on the entity before preparing environment variables",
			);
		}
		// Undecryptable columns arrive as ciphertext that dotenv drops; compose prepends lines, so check each.
		if (source?.split("\n").some((line) => isEncrypted(line.trim()))) {
			throw new Error(
				"Environment variables could not be decrypted. BETTER_AUTH_SECRET or ENCRYPTION_KEY changed after they were saved; restore the previous secret or re-enter the variables.",
			);
		}
	}
	const projectVars = parse(projectEnv ?? "");
	const environmentVars = parse(environmentEnv ?? "");
	const serviceVars = parse(serviceEnv ?? "");

	const resolvedVars = Object.entries(serviceVars).map(([key, value]) => {
		let resolvedValue = value;

		// Replace project variables
		if (projectVars) {
			resolvedValue = resolvedValue.replace(
				/\$\{\{project\.(.*?)\}\}/g,
				(_, ref) => {
					if (projectVars[ref] !== undefined) {
						return projectVars[ref];
					}
					throw new Error(
						`Invalid project environment variable: project.${ref}`,
					);
				},
			);
		}

		// Replace environment variables
		if (environmentVars) {
			resolvedValue = resolvedValue.replace(
				/\$\{\{environment\.(.*?)\}\}/g,
				(_, ref) => {
					if (environmentVars[ref] !== undefined) {
						return environmentVars[ref];
					}
					throw new Error(`Invalid environment variable: environment.${ref}`);
				},
			);
		}

		// Replace self-references (service variables)
		resolvedValue = resolvedValue.replace(/\$\{\{(.*?)\}\}/g, (_, ref) => {
			if (serviceVars[ref] !== undefined) {
				return serviceVars[ref];
			}
			throw new Error(`Invalid service environment variable: ${ref}`);
		});

		return `${key}=${resolvedValue}`;
	});

	return resolvedVars;
};

export const prepareEnvironmentVariablesForShell = (
	serviceEnv: string | null,
	projectEnv?: string | null,
	environmentEnv?: string | null,
): string[] => {
	const envVars = prepareEnvironmentVariables(
		serviceEnv,
		projectEnv,
		environmentEnv,
	);
	// Using shell-quote library to properly escape shell arguments
	// This is the standard way to handle special characters in shell commands
	return envVars.map((env) => quote([env]));
};

export const prepareEnvironmentVariablesForFile = (
	serviceEnv: string | null,
	projectEnv?: string | null,
	environmentEnv?: string | null,
): string[] => {
	const envVars = prepareEnvironmentVariables(
		serviceEnv,
		projectEnv,
		environmentEnv,
	);

	return envVars.map((pair) => {
		const [key, value] = parseEnvironmentKeyValuePair(pair);
		const escapedValue = value
			.replace(/\\/g, "\\\\")
			.replace(/"/g, '\\"')
			.replace(/\$(?!\{[A-Za-z_][A-Za-z0-9_]*(?::?[-+?][^{}]*)?\})/g, "\\$");
		return `${key}="${escapedValue}"`;
	});
};

export const parseEnvironmentKeyValuePair = (
	pair: string,
): [string, string] => {
	const [key, ...valueParts] = pair.split("=");
	if (!key || !valueParts.length) {
		throw new Error(`Invalid environment variable pair: ${pair}`);
	}

	return [key, valueParts.join("=")];
};

export const getEnvironmentVariablesObject = (
	input: string | null,
	projectEnv?: string | null,
	environmentEnv?: string | null,
) => {
	const envs = prepareEnvironmentVariables(input, projectEnv, environmentEnv);

	const jsonObject: Record<string, string> = {};

	for (const pair of envs) {
		const [key, value] = parseEnvironmentKeyValuePair(pair);
		if (key && value) {
			jsonObject[key] = value;
		}
	}

	return jsonObject;
};

export const generateVolumeMounts = (mounts: ApplicationNested["mounts"]) => {
	if (!mounts || mounts.length === 0) {
		return [];
	}

	return mounts
		.filter((mount) => mount.type === "volume")
		.map((mount) => ({
			Type: "volume" as const,
			Source: mount.volumeName || "",
			Target: mount.mountPath,
		}));
};

export const generateShmMount = (
	shmSize: string | null | undefined,
	existingMounts: ReadonlyArray<{ Target?: string }>,
) => {
	if (!shmSize) {
		return [];
	}
	if (!/^[1-9]\d*$/.test(shmSize)) {
		throw new Error("SHM size must be a positive safe integer in bytes");
	}

	const sizeBytes = Number(shmSize);
	if (!Number.isSafeInteger(sizeBytes)) {
		throw new Error("SHM size must be a positive safe integer in bytes");
	}
	if (existingMounts.some((mount) => mount.Target === "/dev/shm")) {
		return [];
	}

	return [
		{
			Target: "/dev/shm",
			Source: "",
			Type: "tmpfs" as const,
			TmpfsOptions: {
				SizeBytes: sizeBytes,
				Mode: 0o1777,
			},
		},
	];
};

type Resources = {
	memoryLimit: string | null;
	memoryReservation: string | null;
	cpuLimit: string | null;
	cpuReservation: string | null;
};
export const calculateResources = ({
	memoryLimit,
	memoryReservation,
	cpuLimit,
	cpuReservation,
}: Resources): ResourceRequirements => {
	return {
		Limits: {
			MemoryBytes: memoryLimit ? Number.parseInt(memoryLimit) : undefined,
			NanoCPUs: cpuLimit ? Number.parseInt(cpuLimit) : undefined,
		},
		Reservations: {
			MemoryBytes: memoryReservation
				? Number.parseInt(memoryReservation)
				: undefined,
			NanoCPUs: cpuReservation ? Number.parseInt(cpuReservation) : undefined,
		},
	};
};

export const generateConfigContainer = (
	application: Partial<ApplicationNested>,
) => {
	const {
		healthCheckSwarm,
		restartPolicySwarm,
		placementSwarm,
		updateConfigSwarm,
		rollbackConfigSwarm,
		modeSwarm,
		labelsSwarm,
		replicas,
		mounts,
		stopGracePeriodSwarm,
		endpointSpecSwarm,
		logDriverSwarm,
		ulimitsSwarm,
	} = application;

	const haveMounts = mounts && mounts.length > 0;
	const normalizedHealthCheck = normalizeSwarmHealthCheck(healthCheckSwarm);
	const logDriver = serviceLogDriver(logDriverSwarm, currentLogLimits());

	return {
		...(normalizedHealthCheck && {
			HealthCheck: normalizedHealthCheck,
		}),
		...(restartPolicySwarm && {
			RestartPolicy: restartPolicySwarm,
		}),
		...(placementSwarm
			? {
					Placement: placementSwarm,
				}
			: {
					// if app have mounts keep manager as constraint
					Placement: {
						Constraints: haveMounts ? ["node.role==manager"] : [],
					},
				}),
		...(labelsSwarm && {
			Labels: labelsSwarm,
		}),
		...(modeSwarm
			? {
					Mode: modeSwarm,
				}
			: {
					// use replicas value if no modeSwarm provided
					Mode: {
						Replicated: {
							Replicas: replicas,
						},
					},
				}),
		...(rollbackConfigSwarm
			? { RollbackConfig: rollbackConfigSwarm }
			: {
					// default rollback config to match update config
					RollbackConfig: {
						Parallelism: 1,
						Order: "start-first",
					},
				}),
		...(updateConfigSwarm
			? { UpdateConfig: updateConfigSwarm }
			: {
					// default config if no updateConfigSwarm provided
					UpdateConfig: {
						Parallelism: 1,
						Order: "start-first",
						FailureAction: "rollback",
					},
				}),
		...(stopGracePeriodSwarm !== null &&
			stopGracePeriodSwarm !== undefined && {
				StopGracePeriod: stopGracePeriodSwarm,
			}),
		...(endpointSpecSwarm && {
			EndpointSpec: {
				...(endpointSpecSwarm.Mode && { Mode: endpointSpecSwarm.Mode }),
				Ports:
					endpointSpecSwarm.Ports?.map((port) => ({
						Protocol: (port.Protocol || "tcp") as "tcp" | "udp" | "sctp",
						TargetPort: port.TargetPort || 0,
						PublishedPort: port.PublishedPort || 0,
						PublishMode: (port.PublishMode || "host") as "ingress" | "host",
					})) || [],
			},
		}),
		...(ulimitsSwarm &&
			ulimitsSwarm.length > 0 && {
				Ulimits: ulimitsSwarm,
			}),
		...(logDriver && { LogDriver: logDriver }),
	};
};

export const generateBindMounts = (mounts: ApplicationNested["mounts"]) => {
	if (!mounts || mounts.length === 0) {
		return [];
	}

	return mounts
		.filter((mount) => mount.type === "bind")
		.map((mount) => ({
			Type: "bind" as const,
			Source: mount.hostPath || "",
			Target: mount.mountPath,
		}));
};

export const generateFileMounts = (
	appName: string,
	service:
		| ApplicationNested
		| LibsqlNested
		| MongoNested
		| MariadbNested
		| MysqlNested
		| PostgresNested
		| RedisNested,
) => {
	const { mounts } = service;
	const { APPLICATIONS_PATH } = paths(!!service.serverId);
	if (!mounts || mounts.length === 0) {
		return [];
	}

	return mounts
		.filter((mount) => mount.type === "file")
		.map((mount) => {
			const fileName = mount.filePath;
			const absoluteBasePath = path.resolve(APPLICATIONS_PATH);
			const directory = path.join(absoluteBasePath, appName, "files");
			const sourcePath = path.join(directory, fileName || "");
			return {
				Type: "bind" as const,
				Source: sourcePath,
				Target: mount.mountPath,
			};
		});
};

export const isValidMountFilePath = (filePath: string) => {
	const relative = path.relative("/base", path.join("/base", filePath));
	return (
		!!relative && relative !== ".." && !relative.startsWith(`..${path.sep}`)
	);
};

const resolveMountFilePath = (outputPath: string, filePath: string) => {
	if (!isValidMountFilePath(filePath)) {
		throw new Error(`Invalid file path: ${filePath}`);
	}
	return path.join(outputPath, filePath);
};

// The lexical path check can't see symlinks planted inside the directory by a container or a repository.
export const assertNoSymlinkEscape = (basePath: string, fullPath: string) => {
	const target = path.resolve(fullPath);
	let existingDirectory = path.dirname(target);
	while (!fs.existsSync(existingDirectory)) {
		existingDirectory = path.dirname(existingDirectory);
	}
	const realBase = fs.realpathSync(basePath);
	const realDirectory = fs.realpathSync(existingDirectory);
	if (
		!`${realDirectory}${path.sep}`.startsWith(`${realBase}${path.sep}`) ||
		fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()
	) {
		throw new Error(`Path escapes its base directory: ${fullPath}`);
	}
};

export const getSymlinkEscapeGuard = (basePath: string, fullPath: string) => {
	const target = path.resolve(fullPath);
	return `
	existing_dir=${quote([path.dirname(target)])};
	while [ ! -e "$existing_dir" ]; do existing_dir="$(dirname "$existing_dir")"; done;
	real_dir="$(cd "$existing_dir" && pwd -P)";
	real_base="$(cd ${quote([basePath])} && pwd -P)";
	case "$real_dir/" in "$real_base/"*) ;; *) echo "Path escapes its base directory" >&2; exit 1;; esac;
	if [ -L ${quote([target])} ]; then echo "Path escapes its base directory" >&2; exit 1; fi;
`;
};

export const createFile = async (
	outputPath: string,
	filePath: string,
	content: string,
) => {
	try {
		const fullPath = resolveMountFilePath(outputPath, filePath);
		fs.mkdirSync(outputPath, { recursive: true });
		assertNoSymlinkEscape(outputPath, fullPath);
		if (fullPath.endsWith(path.sep) || filePath.endsWith("/")) {
			fs.mkdirSync(fullPath, { recursive: true });
			return;
		}

		const directory = path.dirname(fullPath);
		fs.mkdirSync(directory, { recursive: true });
		// Docker creates missing bind sources as empty directories if the stack was deployed before the mount existed
		if (fs.statSync(fullPath, { throwIfNoEntry: false })?.isDirectory()) {
			fs.rmdirSync(fullPath);
		}
		fs.writeFileSync(fullPath, content || "");
	} catch (error) {
		throw error;
	}
};
export const encodeBase64 = (content: string) =>
	Buffer.from(content, "utf-8").toString("base64");

export const getCreateFileCommand = (
	outputPath: string,
	filePath: string,
	content: string,
) => {
	const fullPath = resolveMountFilePath(outputPath, filePath);
	const guard = `
		mkdir -p ${quote([outputPath])};
		${getSymlinkEscapeGuard(outputPath, fullPath)}`;
	if (fullPath.endsWith(path.sep) || filePath.endsWith("/")) {
		return `${guard}
		mkdir -p ${quote([fullPath])};`;
	}

	const directory = path.dirname(fullPath);
	const encodedContent = encodeBase64(content);
	return `${guard}
		mkdir -p ${quote([directory])};
		if [ -d ${quote([fullPath])} ]; then rmdir ${quote([fullPath])}; fi;
		echo "${encodedContent}" | base64 -d > ${quote([fullPath])};
	`;
};

export const getServiceContainer = async (
	appName: string,
	serverId?: string | null,
) => {
	const filter = {
		status: ["running"],
		label: [`com.docker.swarm.service.name=${appName}`],
	};
	const remoteDocker = await getRemoteDocker(serverId);
	const listRunning = () =>
		remoteDocker.listContainers({ filters: JSON.stringify(filter) });

	// Right after an update the old container is still running while Swarm
	// shuts it down, and commands sent to it fail with "is not running".
	// Prefer the container of a task Swarm wants running, and give a
	// restarting service a moment to bring it up.
	for (let attempt = 0; attempt < 15; attempt++) {
		const tasks = await remoteDocker
			.listTasks({
				filters: JSON.stringify({
					service: [appName],
					"desired-state": ["running"],
				}),
			})
			.catch(() => []);
		if (tasks.length === 0) break;
		const wanted = new Set(
			tasks
				.filter((task) => task.Status?.State === "running")
				.map((task) => task.Status?.ContainerStatus?.ContainerID)
				.filter(Boolean),
		);
		const match = (await listRunning()).find((container) =>
			wanted.has(container.Id),
		);
		if (match) return match;
		await new Promise((resolve) => setTimeout(resolve, 2000));
	}

	return (await listRunning())[0] ?? null;
};

/** Waits until no container of a removed service is left, so its volumes can go. */
export const waitForServiceContainersGone = async (
	appName: string,
	serverId?: string | null,
	timeoutMs = 60_000,
) => {
	const remoteDocker = await getRemoteDocker(serverId);
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const containers = await remoteDocker.listContainers({
			all: true,
			filters: JSON.stringify({
				label: [`com.docker.swarm.service.name=${appName}`],
			}),
		});
		if (containers.length === 0) return;
		await new Promise((resolve) => setTimeout(resolve, 2000));
	}
	throw new Error(
		`${appName} still has containers after ${timeoutMs / 1000}s; try again once they have stopped`,
	);
};

export const getComposeContainer = async (
	compose: Compose,
	serviceName: string,
) => {
	try {
		const { appName, composeType, serverId } = compose;
		// 1. Determine the correct labels based on composeType
		const labels: string[] = [];
		if (composeType === "stack") {
			// Labels for Docker Swarm stack services
			labels.push(`com.docker.stack.namespace=${appName}`);
			labels.push(`com.docker.swarm.service.name=${appName}_${serviceName}`);
		} else {
			// Labels for Docker Compose projects (default)
			labels.push(`com.docker.compose.project=${appName}`);
			labels.push(`com.docker.compose.service=${serviceName}`);
		}
		const filter = {
			status: ["running"],
			label: labels,
		};

		const remoteDocker = await getRemoteDocker(serverId);
		const containers = await remoteDocker.listContainers({
			filters: JSON.stringify(filter),
			limit: 1,
		});

		if (containers.length === 0 || !containers[0]) {
			return null;
		}

		const container = containers[0];
		return container;
	} catch (error) {
		throw error;
	}
};

type ServiceHealthStatus = {
	status: "healthy" | "unhealthy";
	message?: string;
};

const checkSwarmServiceRunning = async (
	serviceName: string,
): Promise<ServiceHealthStatus> => {
	try {
		const service = docker.getService(serviceName);
		const info = await service.inspect();
		const replicas = info.Spec?.Mode?.Replicated?.Replicas ?? 0;
		if (replicas === 0) {
			return {
				status: "unhealthy",
				message: "Service has 0 replicas configured",
			};
		}

		// Check that at least one task is actually running
		const tasks = await docker.listTasks({
			filters: JSON.stringify({
				service: [serviceName],
				"desired-state": ["running"],
			}),
		});

		const runningTask = tasks.find((t) => t.Status?.State === "running");

		if (!runningTask) {
			const latestTask = tasks[0];
			const taskState = latestTask?.Status?.State ?? "unknown";
			return {
				status: "unhealthy",
				message: `No running tasks (current state: ${taskState})`,
			};
		}

		return { status: "healthy" };
	} catch (error) {
		return {
			status: "unhealthy",
			message: error instanceof Error ? error.message : "Service not found",
		};
	}
};

const getSwarmServiceContainerId = async (
	serviceName: string,
): Promise<string | null> => {
	try {
		const tasks = await docker.listTasks({
			filters: JSON.stringify({
				service: [serviceName],
				"desired-state": ["running"],
			}),
		});

		const runningTask = tasks.find((t) => t.Status?.State === "running");

		return runningTask?.Status?.ContainerStatus?.ContainerID ?? null;
	} catch {
		return null;
	}
};

export class ServiceConvergenceError extends Error {}

export const waitForSwarmServiceConvergence = async (
	appName: string,
	serverId?: string | null,
	options?: { timeoutMs?: number; intervalMs?: number },
): Promise<void> => {
	const timeoutMs = options?.timeoutMs ?? 45_000;
	const intervalMs = options?.intervalMs ?? 2_000;
	const remoteDocker = await getRemoteDocker(serverId);
	const service = remoteDocker.getService(appName);
	const deadline = Date.now() + timeoutMs;

	let lastState = "unknown";
	while (true) {
		const info = await service.inspect();
		const desiredTasksCount = info.Spec?.Mode?.Replicated?.Replicas ?? 1;

		const tasks = await remoteDocker.listTasks({
			filters: JSON.stringify({ service: [appName] }),
		});
		const currentTasks = tasks.filter(
			(task) => task.DesiredState === "running",
		);
		const runningTasksCount = currentTasks.filter(
			(task) => task.Status?.State === "running",
		).length;

		if (runningTasksCount >= desiredTasksCount) {
			return;
		}

		const failedTask = currentTasks.find((task) =>
			["failed", "rejected"].includes(task.Status?.State ?? ""),
		);
		lastState =
			failedTask?.Status?.Err ??
			failedTask?.Status?.State ??
			currentTasks[0]?.Status?.State ??
			lastState;

		if (Date.now() >= deadline) {
			throw new ServiceConvergenceError(
				`Service ${appName} did not converge within ${timeoutMs}ms: ${runningTasksCount}/${desiredTasksCount} tasks running (last state: ${lastState})`,
			);
		}

		await new Promise((resolve) => setTimeout(resolve, intervalMs));
	}
};

export const checkPostgresHealth = async (): Promise<ServiceHealthStatus> => {
	const serviceCheck = await checkSwarmServiceRunning("dokploy-postgres");
	if (serviceCheck.status === "unhealthy") {
		return serviceCheck;
	}

	// Verify PostgreSQL actually accepts connections
	const containerId = await getSwarmServiceContainerId("dokploy-postgres");
	if (!containerId) {
		return { status: "unhealthy", message: "Could not find running container" };
	}

	try {
		const exec = await docker.getContainer(containerId).exec({
			Cmd: ["pg_isready", "-U", "dokploy"],
			AttachStdout: true,
			AttachStderr: true,
		});
		const stream = await exec.start({});

		const output = await new Promise<string>((resolve) => {
			let data = "";
			stream.on("data", (chunk: Buffer) => {
				data += chunk.toString();
			});
			stream.on("end", () => resolve(data));
		});

		const inspectResult = await exec.inspect();
		if (inspectResult.ExitCode !== 0) {
			return {
				status: "unhealthy",
				message: `PostgreSQL not ready: ${output.trim()}`,
			};
		}

		return { status: "healthy" };
	} catch (error) {
		return {
			status: "unhealthy",
			message:
				error instanceof Error ? error.message : "Failed to check PostgreSQL",
		};
	}
};

export const checkTraefikHealth = async (): Promise<ServiceHealthStatus> => {
	// Traefik can run as a standalone container or a swarm service
	try {
		const container = docker.getContainer("dokploy-traefik");
		const info = await container.inspect();
		if (!info.State.Running) {
			return {
				status: "unhealthy",
				message: "Container is not running",
			};
		}
		return { status: "healthy" };
	} catch {
		// Not a standalone container, check as swarm service
		return checkSwarmServiceRunning("dokploy-traefik");
	}
};
