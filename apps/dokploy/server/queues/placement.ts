import { findApplicationById } from "@dokploy/server";
import { chooseBuildTarget } from "@dokploy/server/services/abhash/builds/placement";
import type { DeploymentJob } from "./queue-types";

/** Decides where an application job builds, once, when it is queued. */
export const placeDeploymentJob = async (
	data: DeploymentJob,
	activeCount: (target: string) => number,
): Promise<DeploymentJob> => {
	if (data.applicationType === "compose") return data;
	const application = await findApplicationById(data.applicationId);
	const choice = await chooseBuildTarget(
		{
			serverId: application.serverId,
			buildServerId: application.buildServerId,
			buildPlacement: application.buildPlacement,
			sourceType: application.sourceType,
			registryId: application.registryId,
			buildRegistryId: application.buildRegistryId,
			organizationId: application.environment.project.organizationId,
		},
		activeCount,
	);
	return { ...data, buildTarget: choice.target, buildNote: choice.note };
};
