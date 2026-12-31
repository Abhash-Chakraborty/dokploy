import { createWriteStream } from "node:fs";
import path from "node:path";
import { IS_CLOUD, paths } from "@dokploy/server/constants";
import type { Schedule } from "@dokploy/server/db/schema/schedule";
import { redactText } from "@dokploy/server/services/abhash/agents/redact";
import { getDokployUrl } from "@dokploy/server/services/admin";
import {
	createDeploymentSchedule,
	updateDeployment,
	updateDeploymentStatus,
} from "@dokploy/server/services/deployment";
import {
	assertScheduleTarget,
	findScheduleById,
	getScheduleDatabase,
	isServiceSchedule,
} from "@dokploy/server/services/schedule";
import { scheduledJobs, scheduleJob as scheduleJobNode } from "node-schedule";
import { quote } from "shell-quote";
import { getComposeContainer, getServiceContainer } from "../docker/utils";
import { formatBuildLogTail } from "../notifications/build-error-message";
import { sendScheduleFailureNotifications } from "../notifications/schedule-failure";
import { execAsync, execAsyncRemote } from "../process/execAsync";
import { spawnAsync } from "../process/spawnAsync";

export const scheduleJob = (schedule: Schedule) => {
	const { cronExpression, scheduleId, timezone } = schedule;

	// Use timezone from schedule, default to UTC if not specified
	const tz = timezone || "UTC";

	scheduleJobNode(
		scheduleId,
		{
			tz,
			rule: cronExpression,
		},
		async () => {
			try {
				await runCommand(scheduleId);
			} catch (error) {
				console.error(`Schedule ${scheduleId} failed:`, error);
			}
		},
	);
};

export const removeScheduleJob = (scheduleId: string) => {
	const currentJob = scheduledJobs[scheduleId];
	currentJob?.cancel();
};

export const runCommand = async (scheduleId: string) => {
	const schedule = await findScheduleById(scheduleId);
	const {
		application,
		command,
		shellType,
		scheduleType,
		compose,
		serviceName,
		appName,
		serverId,
	} = schedule;
	// Rows stored before create/update validated the target can carry extra ids.
	assertScheduleTarget(schedule);

	const deployment = await createDeploymentSchedule({
		scheduleId,
		title: "Schedule",
		description: "Schedule",
	});

	try {
		if (isServiceSchedule(scheduleType)) {
			let containerId = "";
			let serverId = "";
			if (scheduleType === "application" && application) {
				const container = await getServiceContainer(
					application.appName,
					application.serverId,
				);
				containerId = container?.Id || "";
				serverId = application.serverId || "";
			}
			if (scheduleType === "compose" && compose) {
				const container = await getComposeContainer(compose, serviceName || "");
				containerId = container?.Id || "";
				serverId = compose.serverId || "";
			}
			const database = getScheduleDatabase(schedule);
			if (database) {
				const container = await getServiceContainer(
					database.appName,
					database.serverId,
				);
				containerId = container?.Id || "";
				serverId = database.serverId || "";
			}

			if (!containerId) {
				const target = database
					? `${scheduleType} database '${database.name}'`
					: scheduleType === "compose"
						? `service '${serviceName}' of compose '${compose?.name}'`
						: `application '${application?.appName}'`;
				const message = `Container not found for ${target}, make sure the service is running`;
				if (serverId) {
					await execAsyncRemote(
						serverId,
						`echo ${quote([`❌ ${message}`])} >> ${quote([deployment.logPath])}`,
					);
				} else {
					const writeStream = createWriteStream(deployment.logPath, {
						flags: "a",
					});
					writeStream.write(`❌ ${message}\n`);
					writeStream.end();
				}
				throw new Error(message);
			}

			if (serverId) {
				await execAsyncRemote(
					serverId,
					`
					set -e
					echo "Running scheduled command" >> ${quote([deployment.logPath])};
					docker exec ${quote([containerId])} ${quote([shellType])} -c ${quote([command])} >> ${quote([deployment.logPath])} 2>> ${quote([deployment.logPath])} || {
						echo "❌ Command failed" >> ${quote([deployment.logPath])};
						exit 1;
					}
					echo "✅ Command executed successfully" >> ${quote([deployment.logPath])};
					`,
				);
			} else {
				const writeStream = createWriteStream(deployment.logPath, {
					flags: "a",
				});

				try {
					if (IS_CLOUD) {
						writeStream.write(
							"This feature is not available in the cloud version.",
						);
						writeStream.end();
						await updateDeploymentStatus(deployment.deploymentId, "error");
						await notifyScheduleFailure(schedule, deployment.logPath);
						return { ...deployment, status: "error" as const };
					}
					writeStream.write(
						`docker exec ${containerId} ${shellType} -c ${command}\n`,
					);
					await spawnAsync(
						"docker",
						["exec", containerId, shellType, "-c", command],
						(data) => {
							if (writeStream.writable) {
								writeStream.write(data);
							}
						},
					);

					writeStream.write("✅ Command executed successfully\n");
					writeStream.end();
				} catch (error) {
					writeStream.write("❌ Command failed\n");
					writeStream.write(
						error instanceof Error ? error.message : "Unknown error",
					);
					writeStream.end();
					throw error;
				}
			}
		} else if (scheduleType === "dokploy-server") {
			const writeStream = createWriteStream(deployment.logPath, { flags: "a" });
			const { SCHEDULES_PATH } = paths();
			const fullPath = path.join(SCHEDULES_PATH, appName || "");

			await spawnAsync(
				"bash",
				["-c", "./script.sh"],
				async (data) => {
					if (writeStream.writable) {
						// we need to extract the PID and Schedule ID from the data
						const pid = data?.match(/PID: (\d+)/)?.[1];

						if (pid) {
							await updateDeployment(deployment.deploymentId, {
								pid,
							});
						}
						writeStream.write(data);
					}
				},
				{
					cwd: fullPath,
				},
			);
		} else if (scheduleType === "server") {
			const { SCHEDULES_PATH } = paths(true);
			const fullPath = path.join(SCHEDULES_PATH, appName || "");
			const command = `
				set -euo pipefail
				echo "Running script" >> ${deployment.logPath};
				bash -c ${fullPath}/script.sh 2>&1 | tee -a ${deployment.logPath} || {
					echo "❌ Command failed" >> ${deployment.logPath};
					exit 1;
				  }
				echo "✅ Command executed successfully" >> ${deployment.logPath};
			`;
			await execAsyncRemote(serverId, command, async (data) => {
				// we need to extract the PID and Schedule ID from the data
				const pid = data?.match(/PID: (\d+)/)?.[1];
				if (pid) {
					await updateDeployment(deployment.deploymentId, {
						pid,
					});
				}
			});
		}
		await updateDeploymentStatus(deployment.deploymentId, "done");
		return { ...deployment, status: "done" as const };
	} catch {
		await updateDeploymentStatus(deployment.deploymentId, "error");
		await notifyScheduleFailure(schedule, deployment.logPath);
		return { ...deployment, status: "error" as const };
	}
};

const FAILURE_TAIL_LINES = 20;

const readLogTail = async (logPath: string, serverId: string | null) => {
	try {
		const command = `tail -n ${FAILURE_TAIL_LINES} ${quote([logPath])}`;
		const { stdout } = serverId
			? await execAsyncRemote(serverId, command)
			: await execAsync(command);
		return formatBuildLogTail(stdout, FAILURE_TAIL_LINES);
	} catch {
		return "";
	}
};

const describeScheduleTarget = (
	schedule: Awaited<ReturnType<typeof findScheduleById>>,
) => {
	const { application, compose, server } = schedule;
	if (application) {
		const { environment } = application;
		return {
			serviceName: application.name,
			project: environment.project,
			serverId: application.serverId,
			path: `/dashboard/project/${environment.projectId}/environment/${environment.environmentId}/services/application/${application.applicationId}?tab=schedules`,
		};
	}
	if (compose) {
		const { environment } = compose;
		return {
			serviceName: schedule.serviceName
				? `${compose.name} (${schedule.serviceName})`
				: compose.name,
			project: environment.project,
			serverId: compose.serverId,
			path: `/dashboard/project/${environment.projectId}/environment/${environment.environmentId}/services/compose/${compose.composeId}?tab=schedules`,
		};
	}
	if (server) {
		return {
			serviceName: server.name,
			project: null,
			serverId: server.serverId,
			path: `/dashboard/schedules?serverId=${server.serverId}`,
		};
	}
	return {
		serviceName: "Dokploy server",
		project: null,
		serverId: null,
		path: "/dashboard/schedules",
	};
};

// A failed alert must never turn a recorded failure into a thrown error.
const notifyScheduleFailure = async (
	schedule: Awaited<ReturnType<typeof findScheduleById>>,
	logPath: string,
) => {
	try {
		const target = describeScheduleTarget(schedule);
		const organizationId =
			target.project?.organizationId ??
			schedule.server?.organizationId ??
			schedule.organizationId;
		if (!organizationId) return;
		const output = await readLogTail(logPath, target.serverId);
		await sendScheduleFailureNotifications({
			scheduleName: schedule.name,
			serviceName: target.serviceName,
			projectName: target.project?.name ?? null,
			output: redactText(output) || "No output was recorded.",
			scheduleLink: `${await getDokployUrl()}${target.path}`,
			organizationId,
			projectId: target.project?.projectId ?? null,
		});
	} catch (error) {
		console.error(
			`Schedule ${schedule.scheduleId} failure alert failed:`,
			error,
		);
	}
};
