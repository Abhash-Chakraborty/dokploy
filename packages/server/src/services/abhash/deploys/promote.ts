import path from "node:path";
import { quote } from "shell-quote";
import type { ApplicationNested } from "../../../utils/builders";
import { mechanizeDockerContainer } from "../../../utils/builders";
import { getRegistryTag } from "../../../utils/cluster/upload";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { buildRemoteDocker } from "../../../utils/providers/docker";
import { getRemoteDocker } from "../../../utils/servers/remote-docker";
import {
	findApplicationById,
	updateApplicationStatus,
} from "../../application";
import {
	createDeployment,
	updateDeployment,
	updateDeploymentStatus,
} from "../../deployment";
import { findRegistryByIdWithCredentials } from "../../registry";
import { getBlueGreen } from "../blue-green";
import { servingServiceFor } from "../blue-green/logic";
import { withDefaultRegistry } from "../builds/default-registry";
import {
	type PromoteSide,
	pinnedImage,
	pinWithRepoDigest,
	promoteRefusal,
	promoteTitle,
} from "./promote-rules";

export type RegistryLogin = {
	registryUrl: string;
	username: string | null;
	password: string | null;
};

/**
 * The image the app's Swarm service runs, as Swarm pinned it (`repo:tag@sha256:...`).
 * With `applicationId`, a blue-green or canary run that has traffic on the
 * next copy makes that copy the source.
 */
export const runningImageOf = async (
	appName: string,
	serverId: string | null,
	applicationId?: string,
): Promise<string | null> => {
	try {
		const docker = await getRemoteDocker(serverId);
		const name = applicationId
			? servingServiceFor(await getBlueGreen(applicationId), appName)
			: appName;
		const service = await docker.getService(name).inspect();
		const image: string | null =
			service.Spec?.TaskTemplate?.ContainerSpec?.Image ?? null;
		if (!image || pinnedImage(image)) return image;
		// Swarm leaves the digest off when the image was only in the local
		// Docker (no registry resolve at deploy time); the pulled image still
		// records the digest it came from.
		const inspected = await docker
			.getImage(image)
			.inspect()
			.catch(() => null);
		return pinWithRepoDigest(image, inspected?.RepoDigests ?? []) ?? image;
	} catch {
		return null;
	}
};

export const promoteSide = (app: ApplicationNested): PromoteSide => ({
	applicationId: app.applicationId,
	organizationId: app.environment.project.organizationId,
	name: app.name,
	appName: app.appName,
	environmentName: app.environment.name,
	projectName: app.environment.project.name,
	repository:
		app.repository && app.owner
			? `${app.owner}/${app.repository}`
			: (app.customGitUrl ?? app.dockerImage ?? null),
});

/** The registry the running image came from, with its login, or null when it is a local image. */
const registryLoginFor = async (
	app: ApplicationNested,
	image: string,
): Promise<RegistryLogin | null> => {
	if (app.sourceType === "docker") {
		return {
			registryUrl: app.registryUrl ?? "",
			username: app.username,
			password: app.password,
		};
	}
	const pinned = pinnedImage(image);
	const repo = pinned?.repo ?? image.split(":")[0];
	for (const id of [app.registryId, app.buildRegistryId]) {
		if (!id) continue;
		const r = await findRegistryByIdWithCredentials(id);
		const tag = getRegistryTag(r, `${app.appName}:latest`).replace(
			/:latest$/,
			"",
		);
		if (tag === repo) {
			return {
				registryUrl: r.registryUrl,
				username: r.username,
				password: r.password,
			};
		}
	}
	return null;
};

export const inspectPromoteSource = async (applicationId: string) => {
	const app = await withDefaultRegistry(
		await findApplicationById(applicationId),
	);
	const image = await runningImageOf(
		app.appName,
		app.serverId,
		app.applicationId,
	);
	const login = image ? await registryLoginFor(app, image) : null;
	return {
		app,
		side: promoteSide(app),
		image,
		login,
		pinned: pinnedImage(image),
	};
};

/** Throws with the reason when the promote can't happen. */
export const checkPromote = async (
	sourceApplicationId: string,
	targetApplicationId: string,
) => {
	const source = await inspectPromoteSource(sourceApplicationId);
	const target = await findApplicationById(targetApplicationId).catch(
		() => null,
	);
	const refusal = promoteRefusal({
		source: source.side,
		target: target ? promoteSide(target) : null,
		runningImage: source.image,
		inRegistry: !!source.login,
	});
	if (refusal || !source.pinned || !target) {
		throw new Error(refusal ?? "Nothing to promote");
	}
	return { source, target, pinned: source.pinned };
};

/**
 * Deploys `image` on the target with no build. The target keeps its own
 * variables, domains, mounts and deploy settings; only the image changes.
 */
export const promoteApplication = async (input: {
	applicationId: string;
	sourceApplicationId: string;
	image: string;
	titleLog: string;
	descriptionLog: string;
}) => {
	const target = await findApplicationById(input.applicationId);
	const source = await inspectPromoteSource(input.sourceApplicationId);
	const login = source.login ?? {
		registryUrl: "",
		username: null,
		password: null,
	};
	const pinned: ApplicationNested = {
		...target,
		sourceType: "docker",
		dockerImage: input.image,
		registryUrl: login.registryUrl,
		username: login.username,
		password: login.password,
		registry: null,
		registryId: null,
		buildRegistry: null,
		buildRegistryId: null,
		rollbackActive: false,
	};
	const deployment = await createDeployment({
		applicationId: input.applicationId,
		title: input.titleLog,
		description: input.descriptionLog,
	});
	const serverId = target.serverId;
	try {
		const dir = path.dirname(deployment.logPath);
		const command = `set -e; mkdir -p ${quote([dir])}; ${await buildRemoteDocker(pinned)}`;
		const withLog = `(${command}) >> ${quote([deployment.logPath])} 2>&1`;
		if (serverId) await execAsyncRemote(serverId, withLog);
		else await execAsync(withLog);
		await mechanizeDockerContainer(pinned);
		await updateDeploymentStatus(deployment.deploymentId, "done");
		await updateApplicationStatus(input.applicationId, "done");
	} catch (error) {
		await updateDeployment(deployment.deploymentId, {
			errorMessage: error instanceof Error ? error.message : String(error),
		});
		await updateDeploymentStatus(deployment.deploymentId, "error");
		await updateApplicationStatus(input.applicationId, "error");
		throw error;
	}
	return true;
};

export { promoteTitle };
