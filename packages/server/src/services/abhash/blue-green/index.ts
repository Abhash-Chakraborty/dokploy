import { existsSync } from "node:fs";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { quote } from "shell-quote";
import { paths } from "../../../constants";
import { db } from "../../../db";
import {
	abhashBlueGreen,
	abhashRolloutTimeline,
	type BlueGreenEvent,
	type BlueGreenPhase,
	type BlueGreenTarget,
	type DeployStrategy,
	type RolloutPoint,
} from "../../../db/schema";
import {
	type ApplicationNested,
	buildApplicationServiceSettings,
	mechanizeDockerContainer,
} from "../../../utils/builders";
import { encodeBase64 } from "../../../utils/docker/utils";
import {
	execAsync,
	execAsyncRemote,
	sleep,
} from "../../../utils/process/execAsync";
import { getRemoteDocker } from "../../../utils/servers/remote-docker";
import {
	loadOrCreateConfig,
	loadOrCreateConfigRemote,
	readMonitoringConfig,
	withTraefikConfigLock,
	writeAppTraefikConfig,
} from "../../../utils/traefik/application";
import type { FileConfig } from "../../../utils/traefik/file-types";
import { withDefaultRegistry } from "../builds/default-registry";
import { getPlatformDefaults } from "../platform-defaults";
import {
	ACTIVE_PHASES,
	BLOCKING_PHASES,
	type BlueGreenAction,
	BlueGreenStateError,
	blueGreenChecks,
	type GateState,
	nextServiceName,
	nextServiceSpec,
	parseProbeOutput,
	pointConfigAt,
	previewHostFor,
	resumeActionFor,
	stepGate,
	transition,
	withoutPreviewRouter,
	withPreviewRouter,
} from "./logic";
import {
	type CanaryVerdict,
	demuxDockerLogs,
	firstCanaryStep,
	judgeCanary,
	nextCanaryStep,
	normalizeCanarySteps,
	releaseJobSpec,
	releaseServiceName,
	releaseVerdict,
	summarizeAccessLog,
	withCanaryWeights,
	withoutCanary,
} from "./rollout-logic";

export * from "./logic";
export * from "./rollout-logic";

export type BlueGreenRow = typeof abhashBlueGreen.$inferSelect;

export type BlueGreenSettings = Pick<
	BlueGreenRow,
	"healthPath" | "healthTimeoutSeconds" | "askBeforeSwitch" | "keepMinutes"
> &
	Partial<
		Pick<
			BlueGreenRow,
			| "enabled"
			| "strategy"
			| "canarySteps"
			| "canaryStepMinutes"
			| "canarySticky"
			| "canaryMaxErrorPercent"
			| "canaryErrorRatio"
			| "canaryLatencyRatio"
			| "canaryMinRequests"
			| "canaryLowTraffic"
			| "releaseCommand"
			| "releaseTimeoutSeconds"
			| "drainSeconds"
		>
	>;

/** Rows from before strategies existed only had `enabled`. */
export const strategyOf = (
	row: Pick<BlueGreenRow, "enabled"> & { strategy?: DeployStrategy | null },
): DeployStrategy => row.strategy ?? (row.enabled ? "blue_green" : "rolling");

export type BlueGreenApp = ApplicationNested & {
	domains: Parameters<typeof blueGreenChecks>[0]["domains"];
};
type App = BlueGreenApp;

const PROBE_IMAGE = "busybox:1.36";
const PROBE_INTERVAL_MS = 3000;
const HISTORY = 30;

export const getBlueGreen = async (applicationId: string) =>
	(await db.query.abhashBlueGreen.findFirst({
		where: eq(abhashBlueGreen.applicationId, applicationId),
	})) ?? null;

export const checksFor = (app: App) =>
	blueGreenChecks({
		modeSwarm: app.modeSwarm as Record<string, unknown> | null,
		ports: app.ports,
		endpointSpecSwarm: app.endpointSpecSwarm as {
			Ports?: { PublishMode?: string }[];
		} | null,
		mounts: app.mounts,
		domains: app.domains,
		healthCheckSwarm: app.healthCheckSwarm,
	});

export const saveBlueGreenSettings = async (
	organizationId: string,
	app: App,
	settings: BlueGreenSettings,
) => {
	const strategy: DeployStrategy =
		settings.strategy ?? (settings.enabled ? "blue_green" : "rolling");
	const existing = await getBlueGreen(app.applicationId);
	if (
		existing &&
		ACTIVE_PHASES.includes(existing.phase) &&
		strategyOf(existing) !== strategy
	) {
		throw new BlueGreenStateError(
			"A deploy is still moving traffic. Finish or cancel it before changing the strategy.",
		);
	}
	if (strategy !== "rolling") {
		const { blockers } = checksFor(app);
		if (blockers.length > 0) throw new BlueGreenStateError(blockers[0]);
	}
	const values = {
		...settings,
		strategy,
		enabled: strategy !== "rolling",
		...(settings.canarySteps && {
			canarySteps: normalizeCanarySteps(settings.canarySteps),
		}),
		...(settings.releaseCommand !== undefined && {
			releaseCommand: settings.releaseCommand?.trim() || null,
		}),
		updatedAt: new Date(),
	};
	await db
		.insert(abhashBlueGreen)
		.values({ applicationId: app.applicationId, organizationId, ...values })
		.onConflictDoUpdate({ target: abhashBlueGreen.applicationId, set: values });
	return getBlueGreen(app.applicationId);
};

const setState = async (
	row: BlueGreenRow,
	values: Partial<BlueGreenRow> & { phase?: BlueGreenPhase },
	message?: string,
) => {
	const events: BlueGreenEvent[] = message
		? [
				...row.events,
				{
					at: new Date().toISOString(),
					phase: values.phase ?? row.phase,
					message,
				},
			].slice(-HISTORY)
		: row.events;
	const [updated] = await db
		.update(abhashBlueGreen)
		.set({
			...values,
			...(message !== undefined && { message }),
			events,
			updatedAt: new Date(),
		})
		.where(eq(abhashBlueGreen.applicationId, row.applicationId))
		.returning();
	await saveTimeline(updated ?? row);
	return updated ?? row;
};

/** Keeps a per-deployment copy of the run, so its detail view shows it later. */
const saveTimeline = async (row: BlueGreenRow) => {
	if (!row.deploymentId) return;
	try {
		const values = {
			applicationId: row.applicationId,
			strategy: strategyOf(row),
			phase: row.phase,
			events: row.events,
			points: row.points ?? [],
			updatedAt: new Date(),
		};
		await db
			.insert(abhashRolloutTimeline)
			.values({ deploymentId: row.deploymentId, ...values })
			.onConflictDoUpdate({
				target: abhashRolloutTimeline.deploymentId,
				set: values,
			});
	} catch (error) {
		console.error("[rollout] could not save the timeline", error);
	}
};

export const getRolloutTimeline = async (deploymentId: string) =>
	(await db.query.abhashRolloutTimeline.findFirst({
		where: eq(abhashRolloutTimeline.deploymentId, deploymentId),
	})) ?? null;

const move = (
	row: BlueGreenRow,
	action: BlueGreenAction,
	values: Partial<BlueGreenRow>,
	message: string,
) =>
	setState(
		row,
		{
			...values,
			phase: transition(row.phase, action, {
				askBeforeSwitch: row.askBeforeSwitch,
				canary: strategyOf(row) === "canary",
			}),
		},
		message,
	);

const actionLocks = new Map<string, Promise<unknown>>();

const withAppLock = async <T>(applicationId: string, fn: () => Promise<T>) => {
	const previous = actionLocks.get(applicationId) ?? Promise.resolve();
	const current = previous.catch(() => {}).then(fn);
	actionLocks.set(applicationId, current);
	try {
		return await current;
	} finally {
		if (actionLocks.get(applicationId) === current) {
			actionLocks.delete(applicationId);
		}
	}
};

const loadConfig = (app: Pick<App, "appName" | "serverId">) =>
	app.serverId
		? loadOrCreateConfigRemote(app.serverId, app.appName)
		: Promise.resolve(loadOrCreateConfig(app.appName));

/**
 * Every Traefik change of a run happens under the app's config lock, the same
 * one domain writes take, and the stored target changes inside it too.
 */
const rewriteTraefik = (
	app: Pick<App, "appName" | "serverId" | "applicationId">,
	change: (config: FileConfig) => FileConfig,
	active?: BlueGreenTarget,
) =>
	withTraefikConfigLock(app.appName, app.serverId, async () => {
		const config = await loadConfig(app);
		await writeAppTraefikConfig(change(config), app.appName, app.serverId);
		if (active) {
			await db
				.update(abhashBlueGreen)
				.set({ active, updatedAt: new Date() })
				.where(eq(abhashBlueGreen.applicationId, app.applicationId));
		}
	});

const removeNextService = async (app: Pick<App, "appName" | "serverId">) => {
	const docker = await getRemoteDocker(app.serverId);
	const service = docker.getService(nextServiceName(app.appName));
	const exists = await service.inspect().catch(() => null);
	if (!exists) return;
	await service.remove();
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		if (!(await service.inspect().catch(() => null))) return;
		await sleep(500);
	}
};

/**
 * Takes the next copy away once traffic has left it. With a drain time the
 * removal waits in the background, still under the app's lock, so in-flight
 * requests finish and a new deploy can't start a copy that this then removes.
 */
const retireNext = async (
	app: Pick<App, "appName" | "serverId" | "applicationId">,
	row: Pick<BlueGreenRow, "drainSeconds">,
) => {
	const drainMs = (row.drainSeconds ?? 0) * 1000;
	if (drainMs <= 0) return removeNextService(app);
	void withAppLock(app.applicationId, async () => {
		await sleep(drainMs);
		await removeNextService(app);
	}).catch((error) =>
		console.error("[blue-green] could not remove the next copy", error),
	);
};

const startNextService = async (app: App) => {
	await removeNextService(app);
	const { settings, authConfig, docker } =
		await buildApplicationServiceSettings(app);
	const spec = nextServiceSpec(settings, app.appName);
	if (authConfig) {
		await docker.createService(authConfig, spec);
	} else {
		await docker.createService(spec);
	}
	const networks = (spec.TaskTemplate?.Networks ?? []).map((n) => n.Target);
	return {
		docker,
		desired: spec.Mode?.Replicated?.Replicas ?? 1,
		network: networks.includes("dokploy-network")
			? "dokploy-network"
			: (networks[0] ?? "dokploy-network"),
	};
};

const probeHttp = async (
	serverId: string | null,
	network: string,
	url: string,
) => {
	const command = `docker run --rm --network ${quote([network])} ${PROBE_IMAGE} wget -S -O /dev/null -T 5 ${quote([url])} 2>&1 || true`;
	try {
		const { stdout } = serverId
			? await execAsyncRemote(serverId, command)
			: await execAsync(command);
		return parseProbeOutput(stdout);
	} catch (error) {
		return {
			status: null,
			error: error instanceof Error ? error.message : String(error),
		};
	}
};

type Docker = Awaited<ReturnType<typeof getRemoteDocker>>;

const sampleTasks = async (docker: Docker, name: string) => {
	const tasks = await docker.listTasks({
		filters: JSON.stringify({ service: [name] }),
	});
	const running = tasks.filter(
		(t) => t.DesiredState === "running" && t.Status?.State === "running",
	).length;
	const stopped = tasks.filter((t) =>
		["failed", "rejected", "complete", "shutdown"].includes(
			t.Status?.State ?? "",
		),
	);
	const withError = [...tasks]
		.sort((a, b) =>
			String(b.UpdatedAt ?? "").localeCompare(String(a.UpdatedAt ?? "")),
		)
		.find(
			(t) =>
				t.Status?.Err || (t.Status?.State !== "running" && t.Status?.Message),
		);
	return {
		running,
		failed: stopped.length,
		taskError: withError?.Status?.Err ?? null,
	};
};

const healthGate = async (
	app: App,
	started: Awaited<ReturnType<typeof startNextService>>,
	row: BlueGreenRow,
	log: (line: string) => Promise<void>,
) => {
	const checks = checksFor(app);
	const timeoutMs = row.healthTimeoutSeconds * 1000;
	const path = row.healthPath.startsWith("/")
		? row.healthPath
		: `/${row.healthPath}`;
	const url = `http://${nextServiceName(app.appName)}:${checks.probePort}${path}`;
	const begin = Date.now();
	let state: GateState = { passes: 0, reason: null };
	let lastReason: string | null = null;
	while (true) {
		const tasks = await sampleTasks(
			started.docker,
			nextServiceName(app.appName),
		);
		const probe =
			!checks.usesHealthCheck && tasks.running >= started.desired
				? await probeHttp(app.serverId, started.network, url)
				: null;
		const verdict = stepGate(
			state,
			{
				desired: started.desired,
				...tasks,
				usesHealthCheck: checks.usesHealthCheck,
				httpStatus: probe?.status ?? null,
				httpError: probe?.error ?? null,
			},
			{
				elapsedMs: Date.now() - begin,
				timeoutMs,
				port: checks.probePort,
				path,
			},
		);
		if (verdict.reason && verdict.reason !== lastReason) {
			lastReason = verdict.reason;
			await log(`Health check: ${verdict.reason}`);
		} else if (!verdict.reason && verdict.passes > state.passes) {
			await log(
				checks.usesHealthCheck
					? `Health check: all ${started.desired} tasks healthy (${verdict.passes})`
					: `Health check: ${url} answered ${probe?.status} (${verdict.passes})`,
			);
		}
		if (verdict.verdict !== "waiting") return verdict;
		state = verdict;
		await sleep(PROBE_INTERVAL_MS);
	}
};

const deployLogger =
	(logPath: string, serverId: string | null | undefined, tag = "blue-green") =>
	async (line: string) => {
		const command = `echo "${encodeBase64(`[${tag}] ${line}\n`)}" | base64 -d >> ${quote([logPath])}`;
		try {
			if (serverId) await execAsyncRemote(serverId, command);
			else await execAsync(command);
		} catch (error) {
			console.error("[blue-green] could not write the deploy log", error);
		}
	};

/** A deploy can't start while traffic is on the next copy. */
export const assertBlueGreenAllowsDeploy = async (applicationId: string) => {
	const row = await getBlueGreen(applicationId);
	if (row && BLOCKING_PHASES.includes(row.phase)) {
		throw new BlueGreenStateError(
			"A blue-green deploy is still running on this app: traffic is on the new copy. Finish it or switch back, then deploy again.",
		);
	}
	return row;
};

/**
 * Used by a deploy once the image is built. Returns false when the normal
 * rolling update should run instead: blue-green is off, or there is no live
 * copy yet to keep serving.
 */
export const deployWithBlueGreen = async (
	app: App,
	deployment: { deploymentId: string; logPath: string },
	logServerId: string | null | undefined,
) => {
	const row = await getBlueGreen(app.applicationId);
	if (!row || strategyOf(row) === "rolling") return false;
	const strategy = strategyOf(row);
	const log = deployLogger(
		deployment.logPath,
		logServerId,
		strategy === "canary" ? "canary" : "blue-green",
	);
	const docker = await getRemoteDocker(app.serverId);
	const live = await docker
		.getService(app.appName)
		.inspect()
		.catch(() => null);
	if (!live) {
		await log("No live copy yet, so this first deploy starts it directly.");
		return false;
	}
	const checks = checksFor(app);
	if (checks.blockers.length > 0) {
		throw new BlueGreenStateError(
			`Blue-green deploy refused: ${checks.blockers.join(" ")}`,
		);
	}
	return withAppLock(app.applicationId, async () => {
		let current = (await getBlueGreen(app.applicationId)) ?? row;
		if (current.phase === "waiting") {
			await log("A newer deploy replaces the copy that was waiting for you.");
			await clearPreview(app);
		}
		current = await move(
			current,
			"start",
			{
				deploymentId: deployment.deploymentId,
				startedAt: new Date(),
				switchedAt: null,
				keepUntil: null,
				finishedAt: null,
				previewHost: null,
			},
			"Starting the new copy",
		);
		await log(
			`Starting ${nextServiceName(app.appName)} next to the live copy.`,
		);
		for (const warning of checks.warnings) await log(`Note: ${warning}`);
		try {
			const started = await startNextService(app);
			current = await move(current, "check", {}, "Checking the new copy");
			const verdict = await healthGate(app, started, current, log);
			if (verdict.verdict !== "healthy") {
				throw new Error(verdict.reason ?? "The new copy did not get healthy");
			}
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			await removeNextService(app).catch(() => {});
			await move(current, "unhealthy", {}, reason);
			await log(
				`${reason}. Removed the new copy; the live version was not touched.`,
			);
			const message = `${strategy === "canary" ? "Canary" : "Blue-green"} health check failed: ${reason}`;
			await markDeployFailed(current, message);
			throw new Error(message);
		}
		if (strategy === "canary") {
			current = await move(
				current,
				"healthy",
				{
					canaryStep: 0,
					canaryWeight: 0,
					canaryPaused: false,
					points: [],
				},
				"The new copy is healthy",
			);
			try {
				await startCanary(app, current, log);
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error);
				await rewriteTraefik(
					app,
					(config) => withoutCanary(config, app.appName, "live"),
					"live",
				).catch(() => {});
				await removeNextService(app).catch(() => {});
				await setState(
					current,
					{ phase: "failed", active: "live", finishedAt: new Date() },
					`Could not start the canary: ${reason}`,
				);
				throw new Error(`Canary failed to start: ${reason}`);
			}
			return true;
		}
		if (current.askBeforeSwitch) {
			current = await move(current, "healthy", {}, "The new copy is healthy");
			const previewHost = await openPreview(app);
			await setState(current, { previewHost });
			await log(
				previewHost
					? `Waiting for you. Preview the new copy at http://${previewHost}, then switch or cancel on the app page.`
					: "Waiting for you. Switch or cancel on the app page.",
			);
			return true;
		}
		transition(current.phase, "healthy");
		try {
			await applySwitch(app, current);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			await rewriteTraefik(
				app,
				(config) => pointConfigAt(config, app.appName, "live"),
				"live",
			).catch(() => {});
			await removeNextService(app).catch(() => {});
			await setState(
				current,
				{ phase: "failed", active: "live", finishedAt: new Date() },
				`Could not move traffic: ${reason}`,
			);
			throw new Error(`Blue-green switch failed: ${reason}`);
		}
		await log(
			`Switched traffic to the new copy. The old copy stays up for ${current.keepMinutes} min in case you switch back.`,
		);
		return true;
	});
};

const openPreview = async (app: App) => {
	const checks = checksFor(app);
	const domains = app.domains.filter((d) => d.enabled !== false);
	const { baseDomain } = await getPlatformDefaults().catch(() => ({
		baseDomain: null,
	}));
	const host = previewHostFor(app.appName, {
		baseDomain,
		firstHost: domains[0]?.host ?? null,
	});
	if (!host || checks.probePort === null) return null;
	await rewriteTraefik(app, (config) =>
		withPreviewRouter(config, app.appName, {
			host,
			port: checks.probePort ?? 80,
			domain: domains[0] ?? null,
		}),
	);
	return host;
};

const clearPreview = (
	app: Pick<App, "appName" | "serverId" | "applicationId">,
) => rewriteTraefik(app, (config) => withoutPreviewRouter(config, app.appName));

const applySwitch = async (app: App, row: BlueGreenRow) => {
	await rewriteTraefik(
		app,
		(config) =>
			pointConfigAt(
				withoutPreviewRouter(config, app.appName),
				app.appName,
				"next",
			),
		"next",
	);
	const now = new Date();
	const keepUntil = new Date(now.getTime() + row.keepMinutes * 60_000);
	const updated = await setState(
		{ ...row, active: "next" },
		{
			phase: "switched",
			switchedAt: now,
			keepUntil,
			previewHost: null,
			active: "next",
		},
		"Traffic moved to the new copy",
	);
	scheduleFinish(app.applicationId, row.keepMinutes * 60_000);
	return updated;
};

const requireRow = async (applicationId: string) => {
	const row = await getBlueGreen(applicationId);
	if (!row)
		throw new BlueGreenStateError(
			"Blue-green deploys are not set up for this app.",
		);
	return row;
};

export const switchToNext = (app: App) =>
	withAppLock(app.applicationId, async () => {
		const row = await requireRow(app.applicationId);
		transition(row.phase, "switch");
		const docker = await getRemoteDocker(app.serverId);
		const tasks = await sampleTasks(docker, nextServiceName(app.appName));
		if (tasks.running === 0) {
			throw new BlueGreenStateError(
				"The new copy is no longer running. Cancel and deploy again.",
			);
		}
		return applySwitch(app, row);
	});

/** Instant: Traefik goes back to the old copy, which never stopped. */
export const switchBack = (app: App) =>
	withAppLock(app.applicationId, async () => {
		const row = await requireRow(app.applicationId);
		transition(row.phase, "switchBack");
		cancelTimer(app.applicationId);
		await rewriteTraefik(
			app,
			(config) => pointConfigAt(config, app.appName, "live"),
			"live",
		);
		const updated = await move(
			{ ...row, active: "live" },
			"switchBack",
			{ keepUntil: null, finishedAt: new Date(), active: "live" },
			"Switched back to the old copy and removed the new one",
		);
		await retireNext(app, row);
		return updated;
	});

export const cancelBlueGreen = (app: App) =>
	withAppLock(app.applicationId, async () => {
		const row = await requireRow(app.applicationId);
		transition(row.phase, "cancel");
		await clearPreview(app);
		await removeNextService(app);
		return move(
			row,
			"cancel",
			{ finishedAt: new Date(), previewHost: null },
			"Cancelled. The new copy was removed and the live version kept serving.",
		);
	});

/**
 * Rolls the live service to the new image while the next copy carries the
 * traffic, then moves Traefik back and removes the next copy.
 */
export const finishBlueGreen = (app: App) =>
	withAppLock(app.applicationId, () => finishLocked(app));

const finishLocked = async (app: App) => {
	cancelTimer(app.applicationId);
	let row = await requireRow(app.applicationId);
	if (strategyOf(row) === "canary" || row.phase === "canary") {
		await rewriteTraefik(
			app,
			(config) => withoutCanary(config, app.appName, "next"),
			"next",
		);
		row = { ...row, active: "next" };
	}
	if (row.phase !== "finishing") {
		row = await move(
			row,
			"finish",
			{ keepUntil: null, canaryPaused: false },
			"Updating the old copy to the new version",
		);
	}
	try {
		await mechanizeDockerContainer(app);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return move(
			row,
			"finishFailed",
			{},
			`The old copy could not take the new version, so traffic stays on the new copy: ${reason}`,
		);
	}
	await rewriteTraefik(
		app,
		(config) => pointConfigAt(config, app.appName, "live"),
		"live",
	);
	const finished = await move(
		{ ...row, active: "live" },
		"finished",
		{ finishedAt: new Date(), active: "live" },
		"Finished. The app runs the new version under its usual name.",
	);
	await retireNext(app, row);
	return finished;
};

const thresholdsOf = (row: BlueGreenRow) => ({
	maxErrorPercent: row.canaryMaxErrorPercent,
	errorRatio: row.canaryErrorRatio,
	latencyRatio: row.canaryLatencyRatio,
	minRequests: row.canaryMinRequests,
	lowTraffic: row.canaryLowTraffic,
});

const pushPoint = (row: BlueGreenRow, point: RolloutPoint) =>
	[...(row.points ?? []), point].slice(-60);

/** Writes the run's deploy log after the deploy itself returned. */
const runLogger = async (row: BlueGreenRow) => {
	if (!row.deploymentId) return async (_line: string) => {};
	const { findDeploymentById } = await import("../../deployment");
	const deployment = await findDeploymentById(row.deploymentId).catch(
		() => null,
	);
	if (!deployment?.logPath) return async (_line: string) => {};
	return deployLogger(
		deployment.logPath,
		deployment.buildServerId ?? deployment.serverId ?? null,
		"canary",
	);
};

const applyCanaryWeight = async (
	app: Pick<App, "appName" | "serverId" | "applicationId">,
	row: BlueGreenRow,
	step: number,
	weight: number,
	log: (line: string) => Promise<void>,
) => {
	await rewriteTraefik(app, (config) =>
		withCanaryWeights(
			withoutPreviewRouter(config, app.appName),
			app.appName,
			weight,
			{
				sticky: row.canarySticky,
			},
		),
	);
	const now = new Date();
	const updated = await setState(
		row,
		{
			canaryStep: step,
			canaryWeight: weight,
			stepStartedAt: now,
			switchedAt: row.switchedAt ?? now,
			points: pushPoint(row, { at: now.toISOString(), weight, step }),
		},
		`${weight}% of traffic on the new copy`,
	);
	await log(
		`Step ${step + 1}: ${weight}% of traffic on the new copy for ${row.canaryStepMinutes} min.`,
	);
	scheduleCanaryStep(app.applicationId, row.canaryStepMinutes * 60_000);
	return updated;
};

const startCanary = async (
	app: App,
	row: BlueGreenRow,
	log: (line: string) => Promise<void>,
) => {
	const first = firstCanaryStep(row.canarySteps);
	if (first.kind === "finish") {
		await log("The steps go straight to 100%, so the deploy finishes now.");
		void finishBlueGreen(app).catch((error) =>
			console.error("[canary] finish failed", error),
		);
		return;
	}
	await applyCanaryWeight(app, row, first.step, first.weight, log);
};

/** Both copies' numbers since the step began, from Traefik's access log. */
export const readCanaryStats = async (
	app: Pick<App, "appName" | "serverId">,
	from: Date,
	to = new Date(),
) => {
	let raw = "";
	if (app.serverId) {
		const file = path.join(paths(true).DYNAMIC_TRAEFIK_PATH, "access.log");
		raw = await execAsyncRemote(
			app.serverId,
			`tail -n 50000 ${quote([file])} 2>/dev/null || true`,
		)
			.then((r) => r.stdout)
			.catch(() => "");
	} else {
		raw =
			(await readMonitoringConfig({ start: from.toISOString() }).catch(
				() => null,
			)) ?? "";
	}
	return summarizeAccessLog(raw, app.appName, { from, to });
};

const markDeployFailed = async (row: BlueGreenRow, reason: string) => {
	if (!row.deploymentId) return;
	const { updateDeployment } = await import("../../deployment");
	await updateDeployment(row.deploymentId, {
		status: "error",
		errorMessage: reason,
	}).catch((error) =>
		console.error("[canary] could not mark the deploy failed", error),
	);
};

/** Weights back to 100/0 in one write, the new copy goes, the deploy fails with the numbers. */
const failCanary = async (
	app: App,
	row: BlueGreenRow,
	verdict: CanaryVerdict,
	point: RolloutPoint,
	log: (line: string) => Promise<void>,
) => {
	cancelTimer(app.applicationId);
	await rewriteTraefik(
		app,
		(config) => withoutCanary(config, app.appName, "live"),
		"live",
	);
	const updated = await move(
		{ ...row, active: "live" },
		"fail",
		{
			active: "live",
			finishedAt: new Date(),
			canaryWeight: 0,
			points: pushPoint(row, point),
		},
		`Rolled back at ${row.canaryWeight}%. ${verdict.reason}`,
	);
	await log(
		`Rolled back: all traffic is on the live copy again. ${verdict.reason}`,
	);
	await markDeployFailed(row, `Canary rolled back. ${verdict.reason}`);
	await retireNext(app, row);
	return updated;
};

/** Judges the step that just ran, then moves on, holds, finishes or rolls back. */
export const runCanaryStep = (applicationId: string) =>
	withAppLock(applicationId, async () => {
		const row = await getBlueGreen(applicationId);
		if (!row || row.phase !== "canary" || row.canaryPaused) return row;
		const app = await loadBlueGreenApp(applicationId);
		const log = await runLogger(row);
		const now = new Date();
		const stats = await readCanaryStats(app, row.stepStartedAt ?? now, now);
		const verdict = judgeCanary(stats, thresholdsOf(row));
		const stepEndsAt =
			(row.stepStartedAt ?? now).getTime() + row.canaryStepMinutes * 60_000;
		if (now.getTime() < stepEndsAt - 1000 && verdict.verdict !== "fail") {
			scheduleCanaryStep(applicationId, stepEndsAt - now.getTime());
			return row;
		}
		const point: RolloutPoint = {
			at: now.toISOString(),
			weight: row.canaryWeight,
			step: row.canaryStep,
			verdict: verdict.verdict,
			reason: verdict.reason,
			live: stats.live,
			next: stats.next,
		};
		await log(
			`Step ${row.canaryStep + 1} at ${row.canaryWeight}%: ${verdict.reason}`,
		);
		if (verdict.verdict === "fail") {
			return failCanary(app, row, verdict, point, log);
		}
		if (verdict.verdict === "hold") {
			const held = await setState(
				row,
				{ stepStartedAt: now, points: pushPoint(row, point) },
				verdict.reason,
			);
			scheduleCanaryStep(applicationId, row.canaryStepMinutes * 60_000);
			return held;
		}
		const judged = await setState(row, { points: pushPoint(row, point) });
		const next = nextCanaryStep(row.canarySteps, row.canaryStep);
		if (next.kind === "finish") {
			await log("Every step passed. Moving all traffic and finishing.");
			return finishLocked(app);
		}
		return applyCanaryWeight(app, judged, next.step, next.weight, log);
	});

const requireCanary = async (applicationId: string) => {
	const row = await requireRow(applicationId);
	if (row.phase !== "canary") {
		throw new BlueGreenStateError("No canary is running on this app.");
	}
	return row;
};

export const pauseCanary = (app: App) =>
	withAppLock(app.applicationId, async () => {
		const row = await requireCanary(app.applicationId);
		if (row.canaryPaused) return row;
		cancelTimer(app.applicationId);
		return setState(
			row,
			{ canaryPaused: true },
			`Paused at ${row.canaryWeight}%. Traffic stays split until you resume, promote or abort.`,
		);
	});

export const resumeCanary = (app: App) =>
	withAppLock(app.applicationId, async () => {
		const row = await requireCanary(app.applicationId);
		if (!row.canaryPaused) return row;
		const updated = await setState(
			row,
			{ canaryPaused: false, stepStartedAt: new Date() },
			`Resumed at ${row.canaryWeight}%. The step starts over.`,
		);
		scheduleCanaryStep(app.applicationId, row.canaryStepMinutes * 60_000);
		return updated;
	});

/** Skips the remaining steps: all traffic to the new copy, then finish as blue-green does. */
export const promoteCanary = (app: App) =>
	withAppLock(app.applicationId, async () => {
		const row = await requireCanary(app.applicationId);
		cancelTimer(app.applicationId);
		await setState(row, {}, `Promoted at ${row.canaryWeight}% by hand`);
		return finishLocked(app);
	});

export const abortCanary = (app: App) =>
	withAppLock(app.applicationId, async () => {
		const row = await requireCanary(app.applicationId);
		transition(row.phase, "abort");
		cancelTimer(app.applicationId);
		await rewriteTraefik(
			app,
			(config) => withoutCanary(config, app.appName, "live"),
			"live",
		);
		const updated = await move(
			{ ...row, active: "live" },
			"abort",
			{
				active: "live",
				finishedAt: new Date(),
				canaryPaused: false,
				canaryWeight: 0,
				points: pushPoint(row, {
					at: new Date().toISOString(),
					weight: 0,
					step: row.canaryStep,
				}),
			},
			`Aborted at ${row.canaryWeight}%. All traffic is back on the live copy.`,
		);
		await retireNext(app, row);
		return updated;
	});

const RELEASE_POLL_MS = 2000;

type ReleaseTask = {
	Status?: {
		State?: string;
		Err?: string;
		ContainerStatus?: { ExitCode?: number };
	};
};

/**
 * Runs the app's release command once with the new image before any traffic
 * moves. Throws when it fails or times out; the live copy is never touched.
 */
export const runReleaseCommand = async (
	app: App,
	row: Pick<BlueGreenRow, "releaseCommand" | "releaseTimeoutSeconds">,
	log: (line: string) => Promise<void>,
) => {
	const command = row.releaseCommand?.trim();
	if (!command) return;
	const { settings, authConfig, docker } =
		await buildApplicationServiceSettings(app);
	const spec = releaseJobSpec(settings, app.appName, command);
	const name = releaseServiceName(app.appName);
	const service = docker.getService(name);
	const remove = async () => {
		if (await service.inspect().catch(() => null)) {
			await service.remove().catch(() => {});
		}
	};
	await remove();
	await log(`Running the release command: ${command}`);
	if (authConfig) await docker.createService(authConfig, spec);
	else await docker.createService(spec);
	const timeoutMs = row.releaseTimeoutSeconds * 1000;
	const begin = Date.now();
	try {
		while (true) {
			const tasks = (await docker
				.listTasks({ filters: JSON.stringify({ service: [name] }) })
				.catch(() => [])) as ReleaseTask[];
			const task = tasks[0]?.Status;
			const verdict = releaseVerdict(
				task
					? {
							state: task.State ?? null,
							exitCode: task.ContainerStatus?.ExitCode ?? null,
							error: task.Err ?? null,
						}
					: null,
				Date.now() - begin,
				timeoutMs,
			);
			if (verdict.kind === "running") {
				await sleep(RELEASE_POLL_MS);
				continue;
			}
			const output = await service
				.logs({ stdout: true, stderr: true, follow: false, tail: 500 })
				.then((buffer) => demuxDockerLogs(buffer as unknown as Buffer))
				.catch(() => "");
			for (const line of output.split("\n").filter(Boolean)) {
				await log(line);
			}
			if (verdict.kind === "failed") {
				const reason = /exec: "sh": executable file not found/.test(
					verdict.reason,
				)
					? "The release command needs a shell, and this image has none (sh not found). Use an image with sh, or clear the release command"
					: verdict.reason;
				await log(
					`${reason}. Nothing was switched; the live copy kept serving.`,
				);
				throw new Error(reason);
			}
			await log(
				`Release command finished in ${Math.round((Date.now() - begin) / 1000)} s.`,
			);
			return;
		}
	} finally {
		await remove();
	}
};

/**
 * A deploy's last step once the image is built: the release command, then
 * blue-green or canary, else the rolling update `rolling` performs.
 */
export const startWithStrategy = async (
	app: App,
	deployment: { deploymentId: string; logPath: string },
	logServerId: string | null | undefined,
	rolling: () => Promise<unknown>,
) => {
	const row = await getBlueGreen(app.applicationId);
	if (row?.releaseCommand?.trim()) {
		await runReleaseCommand(
			app,
			row,
			deployLogger(deployment.logPath, logServerId, "release"),
		).catch(async (error) => {
			const { updateDeployment } = await import("../../deployment");
			await updateDeployment(deployment.deploymentId, {
				errorMessage: `Release command failed: ${error instanceof Error ? error.message : String(error)}`,
			}).catch(() => {});
			throw error;
		});
	}
	const handled = await deployWithBlueGreen(app, deployment, logServerId);
	if (!handled) await rolling();
};

const timers = new Map<string, ReturnType<typeof setTimeout>>();

const cancelTimer = (applicationId: string) => {
	const timer = timers.get(applicationId);
	if (timer) clearTimeout(timer);
	timers.delete(applicationId);
};

/** The app as a deploy sees it, so the image name and registry match. */
export const loadBlueGreenApp = async (applicationId: string): Promise<App> => {
	const { findApplicationById } = await import("../../application");
	return withDefaultRegistry(
		(await findApplicationById(applicationId)) as unknown as App,
	);
};

const scheduleFinish = (applicationId: string, inMs: number) => {
	cancelTimer(applicationId);
	const timer = setTimeout(
		() => {
			timers.delete(applicationId);
			loadBlueGreenApp(applicationId)
				.then((app) => finishBlueGreen(app))
				.catch((error) =>
					console.error(
						`[blue-green] finish failed for ${applicationId}`,
						error,
					),
				);
		},
		Math.min(inMs, 2_147_000_000),
	);
	timer.unref?.();
	timers.set(applicationId, timer);
};

/**
 * A step is looked at every 15 s, not only when it ends, so a copy that fails
 * outright rolls back within seconds. Only a failure acts early; passing
 * still waits for the whole step.
 */
const CANARY_EARLY_CHECK_MS = 15_000;

const scheduleCanaryStep = (applicationId: string, untilStepEndMs: number) => {
	cancelTimer(applicationId);
	const inMs = Math.min(untilStepEndMs, CANARY_EARLY_CHECK_MS);
	const timer = setTimeout(
		() => {
			timers.delete(applicationId);
			runCanaryStep(applicationId).catch((error) =>
				console.error(`[canary] step failed for ${applicationId}`, error),
			);
		},
		Math.min(inMs, 2_147_000_000),
	);
	timer.unref?.();
	timers.set(applicationId, timer);
};

/** Picks up runs a restart interrupted: timers restart, half-done checks are undone. */
export const resumeBlueGreen = async () => {
	const rows = await db.query.abhashBlueGreen.findMany({
		where: inArray(abhashBlueGreen.phase, ACTIVE_PHASES),
	});
	for (const row of rows) {
		const action = resumeActionFor(row);
		try {
			if (action.kind === "timer") {
				scheduleFinish(row.applicationId, action.inMs);
			} else if (action.kind === "step") {
				scheduleCanaryStep(row.applicationId, action.inMs);
			} else if (action.kind === "finish") {
				void loadBlueGreenApp(row.applicationId)
					.then((app) => finishBlueGreen(app))
					.catch((error) => console.error("[blue-green] resume failed", error));
			} else if (action.kind === "abort") {
				const app = await loadBlueGreenApp(row.applicationId);
				await removeNextService(app).catch(() => {});
				await setState(
					row,
					{ phase: "failed", finishedAt: new Date() },
					action.reason,
				);
			}
		} catch (error) {
			console.error(
				`[blue-green] could not resume ${row.applicationId}`,
				error,
			);
		}
	}
};

const requestLogExists = () => {
	try {
		return existsSync(path.join(paths().DYNAMIC_TRAEFIK_PATH, "access.log"));
	} catch {
		return false;
	}
};

export const describeBlueGreen = async (app: App) => {
	const row = await getBlueGreen(app.applicationId);
	const checks = checksFor(app);
	const docker =
		row && ACTIVE_PHASES.includes(row.phase)
			? await getRemoteDocker(app.serverId).catch(() => null)
			: null;
	const next = docker
		? await sampleTasks(docker, nextServiceName(app.appName)).catch(() => null)
		: null;
	return {
		settings: {
			enabled: row?.enabled ?? false,
			strategy: row ? strategyOf(row) : ("rolling" as DeployStrategy),
			healthPath: row?.healthPath ?? "/",
			healthTimeoutSeconds: row?.healthTimeoutSeconds ?? 180,
			askBeforeSwitch: row?.askBeforeSwitch ?? false,
			keepMinutes: row?.keepMinutes ?? 10,
			canarySteps: row?.canarySteps ?? [5, 25, 50, 100],
			canaryStepMinutes: row?.canaryStepMinutes ?? 3,
			canarySticky: row?.canarySticky ?? false,
			canaryMaxErrorPercent: row?.canaryMaxErrorPercent ?? 1,
			canaryErrorRatio: row?.canaryErrorRatio ?? 2,
			canaryLatencyRatio: row?.canaryLatencyRatio ?? 1.5,
			canaryMinRequests: row?.canaryMinRequests ?? 20,
			canaryLowTraffic: row?.canaryLowTraffic ?? "continue",
			releaseCommand: row?.releaseCommand ?? "",
			releaseTimeoutSeconds: row?.releaseTimeoutSeconds ?? 600,
			drainSeconds: row?.drainSeconds ?? 30,
			stopGracePeriodSeconds:
				app.stopGracePeriodSwarm == null
					? null
					: Math.round(Number(app.stopGracePeriodSwarm) / 1e9),
		},
		checks,
		requestLog: app.serverId ? null : requestLogExists(),
		run: row
			? {
					strategy: strategyOf(row),
					canaryStep: row.canaryStep,
					canaryWeight: row.canaryWeight,
					canaryPaused: row.canaryPaused,
					stepStartedAt: row.stepStartedAt,
					canaryStepMinutes: row.canaryStepMinutes,
					canarySteps: row.canarySteps,
					points: row.points ?? [],
					phase: row.phase,
					active: row.active,
					message: row.message,
					deploymentId: row.deploymentId,
					previewHost: row.previewHost,
					startedAt: row.startedAt,
					switchedAt: row.switchedAt,
					keepUntil: row.keepUntil,
					finishedAt: row.finishedAt,
					events: row.events,
				}
			: null,
		nextService: {
			name: nextServiceName(app.appName),
			running: next?.running ?? 0,
		},
		now: new Date(),
	};
};
