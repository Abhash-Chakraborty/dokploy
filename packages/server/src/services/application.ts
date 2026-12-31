import { join } from "node:path";
import { docker, paths } from "@dokploy/server/constants";
import { db } from "@dokploy/server/db";
import {
	type apiCreateApplication,
	applications,
	buildAppName,
} from "@dokploy/server/db/schema";
import { getAdvancedStats } from "@dokploy/server/monitoring/utils";
import {
	getBuildCommand,
	mechanizeDockerContainer,
} from "@dokploy/server/utils/builders";
import { mechanizePreviewDockerContainer } from "@dokploy/server/utils/builders/preview";
import { sendBuildErrorNotifications } from "@dokploy/server/utils/notifications/build-error";
import { getBuildErrorMessage } from "@dokploy/server/utils/notifications/build-error-message";
import { sendBuildSuccessNotifications } from "@dokploy/server/utils/notifications/build-success";
import {
	execAsync,
	execAsyncRemote,
} from "@dokploy/server/utils/process/execAsync";
import { cloneAzureDevopsRepository } from "@dokploy/server/utils/providers/azure-devops";
import { cloneBitbucketRepository } from "@dokploy/server/utils/providers/bitbucket";
import { buildRemoteDocker } from "@dokploy/server/utils/providers/docker";
import {
	cloneGitRepository,
	getGitCommitInfo,
} from "@dokploy/server/utils/providers/git";
import { cloneGiteaRepository } from "@dokploy/server/utils/providers/gitea";
import { cloneGithubRepository } from "@dokploy/server/utils/providers/github";
import { cloneGitlabRepository } from "@dokploy/server/utils/providers/gitlab";
import { createTraefikConfig } from "@dokploy/server/utils/traefik/application";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { quote } from "shell-quote";
import type { z } from "zod";
import { withImageTag } from "../utils/image-tag";
import {
	assertBlueGreenAllowsDeploy,
	type BlueGreenApp,
	startWithStrategy,
} from "./abhash/blue-green";
import { withDefaultRegistry } from "./abhash/builds/default-registry";
import {
	buildNoteCommand,
	buildServerFor,
	HOST_TARGET,
} from "./abhash/builds/placement";
import { deployedCommitLabel } from "./abhash/ci/deploy-on-ci";
import {
	currentImageId,
	removeSupersededImage,
} from "./abhash/cleanup/service-cleanup";
import { startDeployStatus } from "./abhash/github/commit-status";
import { restoreMaskedValues } from "./abhash/secrets/env-mask";
import { getDokployUrl } from "./admin";
import {
	appendDeploymentLog,
	createDeployment,
	createDeploymentPreview,
	updateDeployment,
	updateDeploymentStatus,
	writeDeploymentErrorLog,
} from "./deployment";
import { commentPreviewStatus } from "./github";
import { generateApplyPatchesCommand } from "./patch";
import {
	assertPreviewSource,
	findPreviewDeploymentById,
	updatePreviewDeployment,
} from "./preview-deployment";
import { validUniqueServerAppName } from "./project";
import { resolveServiceResources } from "./resource-limit-profile";
export type Application = typeof applications.$inferSelect;

export const createApplication = async (
	input: z.infer<typeof apiCreateApplication>,
) => {
	const appName = buildAppName("app", input.appName);

	const valid = await validUniqueServerAppName(appName);
	if (!valid) {
		throw new TRPCError({
			code: "CONFLICT",
			message: "Application with this 'AppName' already exists",
		});
	}

	return await db.transaction(async (tx) => {
		const newApplication = await tx
			.insert(applications)
			.values({
				...input,
				appName,
			})
			.returning()
			.then((value) => value[0]);

		if (!newApplication) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: "Error creating the application",
			});
		}

		if (process.env.NODE_ENV === "development") {
			createTraefikConfig(newApplication.appName);
		}

		return newApplication;
	});
};

export const findApplicationById = async (applicationId: string) => {
	const application = await db.query.applications.findFirst({
		where: eq(applications.applicationId, applicationId),
		with: {
			environment: { with: { project: true } },
			domains: true,
			deployments: true,
			mounts: true,
			redirects: true,
			security: true,
			ports: true,
			gitlab: {
				columns: { secret: false, accessToken: false, refreshToken: false },
			},
			github: {
				columns: {
					githubClientSecret: false,
					githubPrivateKey: false,
					githubWebhookSecret: false,
				},
			},
			bitbucket: { columns: { appPassword: false, apiToken: false } },
			gitea: {
				columns: {
					clientSecret: false,
					accessToken: false,
					refreshToken: false,
				},
			},
			azureDevops: { columns: { personalAccessToken: false } },
			server: true,
			previewDeployments: true,
			registry: { columns: { password: false } },
			buildRegistry: { columns: { password: false } },
			rollbackRegistry: { columns: { password: false } },
		},
	});
	if (!application) {
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "Application not found",
		});
	}
	return application;
};

export const findApplicationByName = async (appName: string) => {
	const application = await db.query.applications.findFirst({
		where: eq(applications.appName, appName),
	});

	return application;
};

export const updateApplication = async (
	applicationId: string,
	applicationData: Partial<Application>,
) => {
	const { appName, ...fields } = applicationData;
	const rest = await restoreMaskedValues(fields, () =>
		db.query.applications.findFirst({
			where: eq(applications.applicationId, applicationId),
		}),
	);
	const application = await db
		.update(applications)
		.set({
			...rest,
		})
		.where(eq(applications.applicationId, applicationId))
		.returning();

	return application[0];
};

export const updateApplicationStatus = async (
	applicationId: string,
	applicationStatus: Application["applicationStatus"],
) => {
	const application = await db
		.update(applications)
		.set({
			applicationStatus: applicationStatus,
		})
		.where(eq(applications.applicationId, applicationId))
		.returning();

	return application;
};

/** Runs the release command, then blue-green, canary or the usual rolling update. */
const startApplicationService = (
	application: Awaited<ReturnType<typeof findApplicationById>>,
	deployment: { deploymentId: string; logPath: string },
	logServerId: string | null | undefined,
) =>
	startWithStrategy(
		application as unknown as BlueGreenApp,
		deployment,
		logServerId,
		() => mechanizeDockerContainer(application),
	);

/** A one-off "deploy without cache" reuses the app's own Clean cache switch. */
const withoutCache = <T extends { cleanCache: boolean | null }>(
	application: T,
	noCache: boolean,
): T => (noCache ? { ...application, cleanCache: true } : application);

const getCloneCommand = async (
	application: Awaited<ReturnType<typeof findApplicationById>> & {
		pullRequestNumber?: string | null;
	},
) => {
	switch (application.sourceType) {
		case "github":
			return cloneGithubRepository(application);
		case "gitlab":
			return cloneGitlabRepository(application);
		case "gitea":
			return cloneGiteaRepository(application);
		case "azure-devops":
			return cloneAzureDevopsRepository(application);
		case "bitbucket":
			return cloneBitbucketRepository(application);
		case "git":
			return cloneGitRepository(application);
		default:
			return "";
	}
};

export const deployApplication = async ({
	applicationId,
	titleLog = "Manual deployment",
	descriptionLog = "",
	buildTarget,
	buildNote,
	noCache = false,
}: {
	applicationId: string;
	titleLog: string;
	descriptionLog: string;
	buildTarget?: string;
	buildNote?: string;
	noCache?: boolean;
}) => {
	const application = withoutCache(
		await withDefaultRegistry(await findApplicationById(applicationId)),
		noCache,
	);
	const serverId = buildServerFor(application, buildTarget);
	const applicationEntity = {
		...application,
		serverId: serverId,
	};

	const buildLink = `${await getDokployUrl()}/dashboard/project/${application.environment.projectId}/environment/${application.environmentId}/services/application/${application.applicationId}?tab=deployments`;
	const deployment = await createDeployment({
		applicationId: applicationId,
		title: titleLog,
		description: descriptionLog,
	});
	const commitStatus = startDeployStatus(application, buildLink);

	try {
		await assertBlueGreenAllowsDeploy(applicationId);
		const buildTargetKey = serverId ?? HOST_TARGET;
		const previousImageId =
			application.sourceType === "docker"
				? null
				: await currentImageId(buildTargetKey, `${application.appName}:latest`);
		let command = `set -e;${buildNoteCommand(buildNote)}`;
		if (application.sourceType === "docker") {
			command += await buildRemoteDocker(application);
		} else {
			command += await getCloneCommand(applicationEntity);
		}

		if (application.sourceType !== "docker") {
			command += await generateApplyPatchesCommand({
				id: application.applicationId,
				type: "application",
				serverId,
			});
		}

		command += await getBuildCommand(application);

		const commandWithLog = `(${command}) >> ${deployment.logPath} 2>&1`;
		if (serverId) {
			await execAsyncRemote(serverId, commandWithLog);
		} else {
			await execAsync(commandWithLog);
		}

		const stillExists = await db.query.applications.findFirst({
			columns: { applicationId: true },
			where: eq(applications.applicationId, applicationId),
		});
		if (!stillExists) return;

		await startApplicationService(application, deployment, serverId);
		await appendDeploymentLog(
			deployment,
			serverId,
			(await resolveServiceResources(application, "application")).adjustments,
		);
		removeSupersededImage(
			[...new Set([buildTargetKey, application.serverId ?? HOST_TARGET])],
			previousImageId,
			previousImageId
				? await currentImageId(buildTargetKey, `${application.appName}:latest`)
				: null,
		);
		await updateDeploymentStatus(deployment.deploymentId, "done");
		await updateApplicationStatus(applicationId, "done");
		commitStatus.finish(true);

		await sendBuildSuccessNotifications({
			projectName: application.environment.project.name,
			applicationName: application.name,
			applicationType: "application",
			buildLink,
			organizationId: application.environment.project.organizationId,
			projectId: application.environment.projectId,
			domains: application.domains,
			environmentName: application.environment.name,
		});
	} catch (error) {
		const errorMessage = await getBuildErrorMessage(
			error,
			deployment.logPath,
			serverId,
		);
		await writeDeploymentErrorLog(deployment, serverId, error);
		await updateDeploymentStatus(deployment.deploymentId, "error");
		await updateApplicationStatus(applicationId, "error");
		commitStatus.finish(false);

		await sendBuildErrorNotifications({
			projectName: application.environment.project.name,
			applicationName: application.name,
			applicationType: "application",
			errorMessage,
			buildLink,
			organizationId: application.environment.project.organizationId,
			projectId: application.environment.projectId,
		});

		throw error;
	} finally {
		if (
			application.sourceType !== "docker" &&
			application.sourceType !== "drop"
		) {
			const commitInfo = await getGitCommitInfo({
				appName: application.appName,
				type: "application",
				serverId: serverId,
			});
			if (commitInfo) {
				await updateDeployment(
					deployment.deploymentId,
					deployedCommitLabel(titleLog, commitInfo, descriptionLog),
				);
			}
		}
	}
	return true;
};

export const rebuildApplication = async ({
	applicationId,
	titleLog = "Rebuild deployment",
	descriptionLog = "",
	buildTarget,
	buildNote,
	noCache = false,
}: {
	applicationId: string;
	titleLog: string;
	descriptionLog: string;
	buildTarget?: string;
	buildNote?: string;
	noCache?: boolean;
}) => {
	const application = withoutCache(
		await withDefaultRegistry(await findApplicationById(applicationId)),
		noCache,
	);
	const serverId = buildServerFor(application, buildTarget);
	const buildLink = `${await getDokployUrl()}/dashboard/project/${application.environment.projectId}/environment/${application.environmentId}/services/application/${application.applicationId}?tab=deployments`;

	const deployment = await createDeployment({
		applicationId: applicationId,
		title: titleLog,
		description: descriptionLog,
	});

	try {
		await assertBlueGreenAllowsDeploy(applicationId);
		const buildTargetKey = serverId ?? HOST_TARGET;
		const previousImageId =
			application.sourceType === "docker"
				? null
				: await currentImageId(buildTargetKey, `${application.appName}:latest`);
		let command = `set -e;${buildNoteCommand(buildNote)}`;
		// Check case for docker only
		command += await getBuildCommand(application);
		const commandWithLog = `(${command}) >> ${deployment.logPath} 2>&1`;
		if (serverId) {
			await execAsyncRemote(serverId, commandWithLog);
		} else {
			await execAsync(commandWithLog);
		}
		const stillExists = await db.query.applications.findFirst({
			columns: { applicationId: true },
			where: eq(applications.applicationId, applicationId),
		});
		if (!stillExists) return;

		await startApplicationService(application, deployment, serverId);
		await appendDeploymentLog(
			deployment,
			serverId,
			(await resolveServiceResources(application, "application")).adjustments,
		);
		removeSupersededImage(
			[...new Set([buildTargetKey, application.serverId ?? HOST_TARGET])],
			previousImageId,
			previousImageId
				? await currentImageId(buildTargetKey, `${application.appName}:latest`)
				: null,
		);
		await updateDeploymentStatus(deployment.deploymentId, "done");
		await updateApplicationStatus(applicationId, "done");

		await sendBuildSuccessNotifications({
			projectName: application.environment.project.name,
			applicationName: application.name,
			applicationType: "application",
			buildLink,
			organizationId: application.environment.project.organizationId,
			projectId: application.environment.projectId,
			domains: application.domains,
			environmentName: application.environment.name,
		});
	} catch (error) {
		await writeDeploymentErrorLog(deployment, serverId, error);
		await updateDeploymentStatus(deployment.deploymentId, "error");
		await updateApplicationStatus(applicationId, "error");
		throw error;
	}

	return true;
};

interface PreviewDeploymentJob {
	applicationId: string;
	titleLog: string;
	descriptionLog: string;
	previewDeploymentId: string;
	buildTarget?: string;
	buildNote?: string;
}

const runPreviewDeployment = async (
	{
		applicationId,
		titleLog,
		descriptionLog,
		previewDeploymentId,
		buildTarget,
		buildNote,
	}: PreviewDeploymentJob,
	pullCode: boolean,
) => {
	const application = await findApplicationById(applicationId);
	const preview = await findPreviewDeploymentById(previewDeploymentId);
	const deployment = await createDeploymentPreview({
		title: titleLog,
		description: descriptionLog,
		previewDeploymentId,
	});

	const buildServerId = buildServerFor(application, buildTarget) ?? null;
	const runOn = (serverId: string | null, command: string) =>
		serverId ? execAsyncRemote(serverId, command) : execAsync(command);

	if (pullCode) {
		await updatePreviewDeployment(previewDeploymentId, {
			createdAt: new Date().toISOString(),
		});
	}

	try {
		assertPreviewSource(application.sourceType, preview);
		await commentPreviewStatus(application, preview, "running");

		const sourceAppName = application.appName;
		const deployUrl = `DOKPLOY_DEPLOY_URL=${preview.domain?.host}`;
		application.appName = preview.appName;
		application.env = `${application.previewEnv ?? ""}\n${deployUrl}`;
		application.buildArgs = `${application.previewBuildArgs ?? ""}\n${deployUrl}`;
		application.buildSecrets = `${application.previewBuildSecrets ?? ""}\n${deployUrl}`;
		application.rollbackActive = false;
		application.rollbackRegistry = null;
		// The source application already holds its published ports.
		application.ports = [];
		if (application.endpointSpecSwarm) {
			application.endpointSpecSwarm.Ports = [];
		}
		if (application.dockerImage && preview.imageTag) {
			application.dockerImage = withImageTag(
				application.dockerImage,
				preview.imageTag,
			);
		}
		if (application.previewIsolatedVolumes) {
			application.mounts = application.mounts
				.filter((mount) => mount.type !== "bind")
				.map((mount) =>
					mount.type === "volume"
						? {
								...mount,
								volumeName: `${preview.appName}-${mount.volumeName}`,
							}
						: mount,
				);
		}

		const codePath = join(
			paths(!!buildServerId).APPLICATIONS_PATH,
			preview.appName,
			"code",
		);
		const hasCode =
			!pullCode &&
			application.sourceType !== "docker" &&
			(await runOn(
				buildServerId,
				`git --git-dir=${quote([join(codePath, ".git")])} rev-parse --verify --quiet HEAD`,
			).then(
				() => true,
				() => false,
			));

		let command = `set -e;${buildNoteCommand(buildNote)}`;
		if (application.sourceType === "docker") {
			command += await buildRemoteDocker(application);
		} else if (!hasCode) {
			command += await getCloneCommand({
				...application,
				serverId: buildServerId,
				branch: preview.branch,
				gitlabBranch: preview.branch,
				giteaBranch: preview.branch,
				bitbucketBranch: preview.branch,
				azureDevopsBranch: preview.branch,
				customGitBranch: preview.branch,
				pullRequestNumber: preview.pullRequestNumber,
			});
		}
		command += await getBuildCommand(application);
		await runOn(buildServerId, `(${command}) >> ${deployment.logPath} 2>&1`);

		if (application.mounts.some((mount) => mount.type === "file")) {
			const { APPLICATIONS_PATH } = paths(!!application.serverId);
			const from = join(APPLICATIONS_PATH, sourceAppName, "files");
			const to = join(APPLICATIONS_PATH, preview.appName, "files");
			await runOn(
				application.serverId,
				`mkdir -p ${quote([to])} && cp -a ${quote([`${from}/.`])} ${quote([to])}`,
			);
		}

		const isActive = await mechanizePreviewDockerContainer(
			application,
			previewDeploymentId,
		);
		if (!isActive) return false;

		await updateDeploymentStatus(deployment.deploymentId, "done");
		await updatePreviewDeployment(previewDeploymentId, {
			previewStatus: "done",
		});
		await commentPreviewStatus(application, preview, "success");
	} catch (error) {
		await writeDeploymentErrorLog(deployment, buildServerId, error);
		await updateDeploymentStatus(deployment.deploymentId, "error");
		await updatePreviewDeployment(previewDeploymentId, {
			previewStatus: "error",
		});
		await commentPreviewStatus(application, preview, "error");
		throw error;
	}

	return true;
};

export const deployPreviewApplication = (job: PreviewDeploymentJob) =>
	runPreviewDeployment(job, true);

export const rebuildPreviewApplication = (job: PreviewDeploymentJob) =>
	runPreviewDeployment(job, false);

export const getApplicationStats = async (appName: string) => {
	if (appName === "dokploy") {
		return await getAdvancedStats(appName);
	}
	const filter = {
		status: ["running"],
		label: [`com.docker.swarm.service.name=${appName}`],
	};

	const containers = await docker.listContainers({
		filters: JSON.stringify(filter),
	});

	const container = containers[0];
	if (!container || container?.State !== "running") {
		return null;
	}

	const data = await getAdvancedStats(appName);

	return data;
};
