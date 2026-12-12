import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../../db";
import {
	type AutoscaleDecision,
	abhashAutoscale,
	applications,
} from "../../../db/schema";
import { getRemoteDocker } from "../../../utils/servers/remote-docker";
import { getAllContainerStats, getSwarmNodes } from "../../docker";
import { isEdgeForwarded } from "../edge";
import { defineJob } from "../jobs/registry";
import { averageTaskLoad, decideScale } from "./logic";

export const AUTOSCALE_JOB = "apps.autoscale";
const HISTORY = 20;

export type AutoscaleRow = typeof abhashAutoscale.$inferSelect;

export const getAutoscale = (applicationId: string) =>
	db.query.abhashAutoscale.findFirst({
		where: eq(abhashAutoscale.applicationId, applicationId),
	});

export const saveAutoscale = async (
	organizationId: string,
	applicationId: string,
	settings: {
		enabled: boolean;
		minReplicas: number;
		maxReplicas: number;
		cpuTarget: number | null;
		memoryTarget: number | null;
		cooldownSeconds: number;
	},
) => {
	const values = { ...settings, updatedAt: new Date() };
	await db
		.insert(abhashAutoscale)
		.values({ applicationId, organizationId, ...values })
		.onConflictDoUpdate({ target: abhashAutoscale.applicationId, set: values });
	return getAutoscale(applicationId);
};

/**
 * The same call a deploy makes at its end: read the live spec, change the
 * replica count and hand it back to Swarm, which rolls tasks per the app's
 * update config. The stored count follows, so the next deploy keeps it.
 */
export const setApplicationReplicas = async (
	applicationId: string,
	replicas: number,
) => {
	const app = await db.query.applications.findFirst({
		where: eq(applications.applicationId, applicationId),
		columns: { appName: true, serverId: true, modeSwarm: true },
	});
	if (!app) throw new Error("Application not found");
	if (app.modeSwarm && !app.modeSwarm.Replicated) {
		throw new Error("The app runs in global mode, which has no replica count");
	}
	const docker = await getRemoteDocker(app.serverId);
	const service = docker.getService(app.appName);
	const info = await service.inspect();
	const spec = info.Spec;
	spec.Mode = { Replicated: { Replicas: replicas } };
	await service.update({ version: Number(info.Version.Index), ...spec });
	await db
		.update(applications)
		.set({
			replicas,
			...(app.modeSwarm?.Replicated && {
				modeSwarm: { ...app.modeSwarm, Replicated: { Replicas: replicas } },
			}),
		})
		.where(eq(applications.applicationId, applicationId));
};

const record = (row: AutoscaleRow, decision: AutoscaleDecision) =>
	[decision, ...(row.decisions ?? [])].slice(0, HISTORY);

export const evaluateAutoscale = async (now = new Date()) => {
	const rows = await db.query.abhashAutoscale.findMany({
		where: eq(abhashAutoscale.enabled, true),
	});
	if (rows.length === 0) return { checked: 0, scaled: [] as string[] };
	const apps = await db.query.applications.findMany({
		columns: {
			applicationId: true,
			name: true,
			appName: true,
			serverId: true,
			replicas: true,
			modeSwarm: true,
		},
	});
	const byId = new Map(apps.map((app) => [app.applicationId, app]));
	const statsByServer = new Map<
		string,
		Awaited<ReturnType<typeof getAllContainerStats>>
	>();
	const scaled: string[] = [];
	for (const row of rows) {
		const app = byId.get(row.applicationId);
		if (!app || (app.modeSwarm && !app.modeSwarm.Replicated)) continue;
		const current = app.modeSwarm?.Replicated?.Replicas ?? app.replicas;
		const key = app.serverId ?? "";
		if (!statsByServer.has(key)) {
			statsByServer.set(
				key,
				await getAllContainerStats(app.serverId ?? undefined),
			);
		}
		const load = averageTaskLoad(app.appName, statsByServer.get(key) ?? []);
		const result = decideScale({
			minReplicas: row.minReplicas,
			maxReplicas: row.maxReplicas,
			cpuTarget: row.cpuTarget,
			memoryTarget: row.memoryTarget,
			cooldownSeconds: row.cooldownSeconds,
			current,
			cpu: load.cpu,
			memory: load.memory,
			lastScaledAt: row.lastScaledAt,
			now,
		});
		const decision: AutoscaleDecision = {
			at: now.toISOString(),
			action: result.action,
			from: current,
			to: result.to,
			reason: result.reason,
			cpu: load.cpu,
			memory: load.memory,
		};
		if (result.action === "hold") {
			const last = row.decisions?.[0];
			if (last?.action === "hold" && last.reason === decision.reason) continue;
			await db
				.update(abhashAutoscale)
				.set({ decisions: record(row, decision) })
				.where(eq(abhashAutoscale.applicationId, row.applicationId));
			continue;
		}
		try {
			await setApplicationReplicas(app.applicationId, result.to);
			scaled.push(`${app.name}: ${current} to ${result.to}`);
			await db
				.update(abhashAutoscale)
				.set({ lastScaledAt: now, decisions: record(row, decision) })
				.where(eq(abhashAutoscale.applicationId, row.applicationId));
		} catch (error) {
			await db
				.update(abhashAutoscale)
				.set({
					decisions: record(row, {
						...decision,
						action: "hold",
						to: current,
						reason: `Could not scale: ${error instanceof Error ? error.message : String(error)}`,
					}),
				})
				.where(eq(abhashAutoscale.applicationId, row.applicationId));
		}
	}
	return { checked: rows.length, scaled };
};

export const autoscaleJob = defineJob({
	type: AUTOSCALE_JOB,
	queue: "abhash-infra",
	input: z.object({}).default({}),
	title: () => "Scale apps on load",
	timeoutMs: 2 * 60_000,
	ephemeral: (result) =>
		((result as { scaled?: unknown[] } | null)?.scaled?.length ?? 0) === 0,
	run: async ({ log }) => {
		const result = await evaluateAutoscale();
		for (const line of result.scaled) await log(line);
		return result;
	},
});

/** What Swarm can do for one app across servers, read from the live cluster. */
export const describeSpread = async (applicationId: string) => {
	const app = await db.query.applications.findFirst({
		where: eq(applications.applicationId, applicationId),
		columns: {
			replicas: true,
			serverId: true,
			placementSwarm: true,
			healthCheckSwarm: true,
			modeSwarm: true,
			appName: true,
		},
	});
	if (!app) throw new Error("Application not found");
	const nodes = ((await getSwarmNodes(app.serverId ?? undefined)) ?? []) as {
		Hostname?: string;
		Status?: string;
		Availability?: string;
		ManagerStatus?: string;
	}[];
	const ready = nodes.filter(
		(node) => node.Status === "Ready" && node.Availability === "Active",
	);
	const spread = (app.placementSwarm?.Preferences ?? []).some(
		(preference) => "Spread" in preference,
	);
	return {
		replicas: app.replicas,
		global: !!app.modeSwarm && !app.modeSwarm.Replicated,
		edgeForwarded: await isEdgeForwarded(app.serverId),
		nodes: nodes.map((node) => ({
			hostname: node.Hostname ?? "",
			status: node.Status ?? "",
			availability: node.Availability ?? "",
			manager: !!node.ManagerStatus,
		})),
		readyNodes: ready.length,
		spreadPreference: spread,
		constraints: app.placementSwarm?.Constraints ?? [],
		healthCheck: !!app.healthCheckSwarm?.Test?.length,
	};
};
