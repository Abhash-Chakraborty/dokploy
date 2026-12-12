import { and, desc, eq } from "drizzle-orm";
import { db } from "../../../db";
import {
	abhashDeployGuard,
	abhashHeldDeploy,
	abhashServiceDeploySetting,
	applications,
	compose,
	type FreezeWindow,
} from "../../../db/schema";
import { activeFreeze } from "./freeze";

export type DeployServiceType = "application" | "compose";

export type DeployGuards = {
	environmentId: string;
	freezeWindows: FreezeWindow[];
	requireApproval: boolean;
};

export const getDeployGuards = async (
	environmentId: string,
): Promise<DeployGuards> => {
	const row = await db.query.abhashDeployGuard.findFirst({
		where: eq(abhashDeployGuard.environmentId, environmentId),
	});
	return {
		environmentId,
		freezeWindows: row?.freezeWindows ?? [],
		requireApproval: row?.requireApproval ?? false,
	};
};

export const saveDeployGuards = async (
	organizationId: string,
	guards: DeployGuards,
) => {
	await db
		.insert(abhashDeployGuard)
		.values({
			environmentId: guards.environmentId,
			organizationId,
			freezeWindows: guards.freezeWindows,
			requireApproval: guards.requireApproval,
		})
		.onConflictDoUpdate({
			target: abhashDeployGuard.environmentId,
			set: {
				freezeWindows: guards.freezeWindows,
				requireApproval: guards.requireApproval,
				updatedAt: new Date(),
			},
		});
	return getDeployGuards(guards.environmentId);
};

export type DeployService = {
	serviceType: DeployServiceType;
	serviceId: string;
	name: string;
	appName: string;
	environmentId: string;
	environmentName: string;
	projectId: string;
	organizationId: string;
};

export const findDeployService = async (
	serviceType: DeployServiceType,
	serviceId: string,
): Promise<DeployService | null> => {
	const environment = {
		columns: { environmentId: true, name: true, projectId: true },
		with: { project: { columns: { organizationId: true } } },
	} as const;
	const row =
		serviceType === "application"
			? await db.query.applications.findFirst({
					where: eq(applications.applicationId, serviceId),
					columns: { name: true, appName: true },
					with: { environment },
				})
			: await db.query.compose.findFirst({
					where: eq(compose.composeId, serviceId),
					columns: { name: true, appName: true },
					with: { environment },
				});
	if (!row) return null;
	return {
		serviceType,
		serviceId,
		name: row.name,
		appName: row.appName,
		environmentId: row.environment.environmentId,
		environmentName: row.environment.name,
		projectId: row.environment.projectId,
		organizationId: row.environment.project.organizationId,
	};
};

/** The guards that apply to a service right now. */
export const guardsForService = async (service: DeployService) => {
	const guards = await getDeployGuards(service.environmentId);
	return { guards, freeze: activeFreeze(guards.freezeWindows) };
};

export const holdDeploy = async (input: {
	service: DeployService;
	job: Record<string, unknown>;
	reason: string;
}) => {
	const [row] = await db
		.insert(abhashHeldDeploy)
		.values({
			organizationId: input.service.organizationId,
			environmentId: input.service.environmentId,
			serviceType: input.service.serviceType,
			serviceId: input.service.serviceId,
			serviceName: input.service.name,
			job: input.job,
			reason: input.reason,
		})
		.returning();
	return row;
};

export const listHeldDeploys = (environmentId: string) =>
	db.query.abhashHeldDeploy.findMany({
		where: eq(abhashHeldDeploy.environmentId, environmentId),
		orderBy: [desc(abhashHeldDeploy.createdAt)],
		limit: 100,
	});

/** Removes the held deploy and returns it, so only one caller can release it. */
export const takeHeldDeploy = async (organizationId: string, id: string) => {
	const [row] = await db
		.delete(abhashHeldDeploy)
		.where(
			and(
				eq(abhashHeldDeploy.id, id),
				eq(abhashHeldDeploy.organizationId, organizationId),
			),
		)
		.returning();
	return row ?? null;
};

export const getServiceDeploySetting = async (serviceId: string) => {
	const row = await db.query.abhashServiceDeploySetting.findFirst({
		where: eq(abhashServiceDeploySetting.serviceId, serviceId),
	});
	return { stopRunningBuild: row?.stopRunningBuild ?? false };
};

export const saveServiceDeploySetting = async (input: {
	service: DeployService;
	stopRunningBuild: boolean;
}) => {
	await db
		.insert(abhashServiceDeploySetting)
		.values({
			serviceId: input.service.serviceId,
			serviceType: input.service.serviceType,
			organizationId: input.service.organizationId,
			stopRunningBuild: input.stopRunningBuild,
		})
		.onConflictDoUpdate({
			target: abhashServiceDeploySetting.serviceId,
			set: { stopRunningBuild: input.stopRunningBuild, updatedAt: new Date() },
		});
	return getServiceDeploySetting(input.service.serviceId);
};
