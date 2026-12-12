import { eq, inArray } from "drizzle-orm";
import { quote } from "shell-quote";
import { db } from "../../../db";
import {
	abhashBlueGreen,
	type BlueGreenEvent,
	type BlueGreenPhase,
	type BlueGreenTarget,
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

export * from "./logic";

export type BlueGreenRow = typeof abhashBlueGreen.$inferSelect;

export type BlueGreenSettings = Pick<
	BlueGreenRow,
	| "enabled"
	| "healthPath"
	| "healthTimeoutSeconds"
	| "askBeforeSwitch"
	| "keepMinutes"
>;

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
	if (settings.enabled) {
		const { blockers } = checksFor(app);
		if (blockers.length > 0) throw new BlueGreenStateError(blockers[0]);
	}
	const values = { ...settings, updatedAt: new Date() };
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
	return updated ?? row;
};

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
	(logPath: string, serverId: string | null | undefined) =>
	async (line: string) => {
		const command = `echo "${encodeBase64(`[blue-green] ${line}\n`)}" | base64 -d >> ${quote([logPath])}`;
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
	if (!row?.enabled) return false;
	const log = deployLogger(deployment.logPath, logServerId);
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
			throw new Error(`Blue-green health check failed: ${reason}`);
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
		await removeNextService(app);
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
	withAppLock(app.applicationId, async () => {
		cancelTimer(app.applicationId);
		let row = await requireRow(app.applicationId);
		if (row.phase !== "finishing") {
			row = await move(
				row,
				"finish",
				{ keepUntil: null },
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
		await removeNextService(app);
		return move(
			{ ...row, active: "live" },
			"finished",
			{ finishedAt: new Date(), active: "live" },
			"Finished. The app runs the new version under its usual name.",
		);
	});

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
			healthPath: row?.healthPath ?? "/",
			healthTimeoutSeconds: row?.healthTimeoutSeconds ?? 180,
			askBeforeSwitch: row?.askBeforeSwitch ?? false,
			keepMinutes: row?.keepMinutes ?? 10,
		},
		checks,
		run: row
			? {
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
