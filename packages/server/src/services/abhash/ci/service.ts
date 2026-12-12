import { and, eq, isNotNull, ne } from "drizzle-orm";
import { db } from "../../../db";
import { github, server } from "../../../db/schema";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { getHostRoles, getPressure, HOST_TARGET } from "../builds/placement";
import { generateJitConfig, workflowRunOrigin } from "../github/hub";
import { getPlatformDefaults } from "../platform-defaults";
import { workflowBlocked } from "../security/service";
import {
	ACTIVE_STATUSES,
	type CiJobStatus,
	decideWorkflowJob,
	RUNNER_LABELS,
	type WorkflowJobPayload,
	wantsDokployRunner,
} from "./decide";
import { cleanupCiLogs, recordWorkflowJob } from "./history";
import {
	type CiJob,
	findCiJob,
	findCiJobByRunner,
	insertCiJob,
	listCiJobs,
	patchCiJob,
} from "./jobs";
import { type CiCandidate, pickCiTarget } from "./placement";
import {
	cachePruneScript,
	cacheVolumeName,
	clearCacheScript,
	launchRunnerScript,
	listCiContainersScript,
	parseCiContainers,
	teardownScript,
} from "./runner";
import { type CiSettings, getCiRepo, getCiSettings } from "./settings";

const MAX_ATTEMPTS = 3;
// GitHub drops a job that no runner picked up within a day.
const QUEUE_LIMIT_MS = 24 * 60 * 60_000;
const IDLE_LIMIT_MS = 15 * 60_000;
const MISSING_GRACE_MS = 2 * 60_000;

const isActive = (status: CiJobStatus) => ACTIVE_STATUSES.includes(status);

const runOn = (target: string, script: string) =>
	target === HOST_TARGET ? execAsync(script) : execAsyncRemote(target, script);

const describe = (error: unknown) => {
	const stderr = (error as { stderr?: string })?.stderr?.trim();
	const lastLine = stderr?.split("\n").filter(Boolean).pop();
	const message = error instanceof Error ? error.message : String(error);
	return (lastLine || message).slice(0, 300);
};

const teardown = async (job: Pick<CiJob, "id" | "target">) => {
	if (!job.target) return;
	await runOn(job.target, teardownScript(job.id)).catch((error) =>
		console.error(`[ci] teardown of job ${job.id} failed: ${describe(error)}`),
	);
};

type ProviderRow = NonNullable<Awaited<ReturnType<typeof providerById>>>;

const providerById = (githubId: string) =>
	db.query.github.findFirst({
		where: eq(github.githubId, githubId),
		with: { gitProvider: true },
	});

const splitRepo = (repo: string) => {
	const [owner = "", name = ""] = repo.split("/");
	return { owner, name };
};

/** Every server that takes builds, with its load and running CI jobs. */
export const ciTargets = async (
	organizationId: string,
	jobs: CiJob[],
): Promise<CiCandidate[]> => {
	const roles = await getHostRoles();
	const rows = await db.query.server.findMany({
		where: and(
			eq(server.organizationId, organizationId),
			ne(server.serverType, "deploy"),
			eq(server.serverStatus, "active"),
			isNotNull(server.sshKeyId),
		),
		columns: { serverId: true, name: true },
	});
	const all = [
		...(roles.build ? [{ id: HOST_TARGET, name: "This server" }] : []),
		...rows.map((r) => ({ id: r.serverId, name: r.name })),
	];
	return Promise.all(
		all.map(async (c) => ({
			...c,
			pressure: await getPressure(c.id),
			running: jobs.filter((j) => isActive(j.status) && j.target === c.id)
				.length,
		})),
	);
};

/** The servers this organization lets run CI. */
export const ciCandidates = async (
	organizationId: string,
	settings: Pick<CiSettings, "servers">,
	jobs: CiJob[],
): Promise<CiCandidate[]> =>
	(await ciTargets(organizationId, jobs)).filter((c) =>
		settings.servers.includes(c.id),
	);

const launch = async (
	job: CiJob,
	placement: { target: string; name: string },
	settings: CiSettings,
) => {
	const attempt = job.attempts + 1;
	const runnerName = `dokploy-${job.id}-${attempt}`;
	const repoSettings = await getCiRepo(job.organizationId, job.repo);
	const volume = cacheVolumeName(job.repo);
	const busy = (await listCiJobs()).some(
		(j) =>
			j.id !== job.id &&
			isActive(j.status) &&
			j.target === placement.target &&
			j.cacheVolume === volume,
	);
	// Two Docker daemons can't share one data root, so a second job of the
	// same repository on the same server starts without the cache.
	const cacheVolume =
		settings.cache && !repoSettings.noCache && !busy ? volume : null;
	await patchCiJob(job.id, {
		status: "starting",
		target: placement.target,
		targetName: placement.name,
		runnerName,
		cacheVolume,
		attempts: attempt,
		reason: null,
	});
	try {
		const provider = await providerById(job.githubId);
		if (!provider)
			throw new Error("The GitHub connection for this job is gone");
		const { owner, name } = splitRepo(job.repo);
		const jitConfig = await generateJitConfig(provider, owner, name, {
			name: runnerName,
			labels: [...RUNNER_LABELS],
		});
		const { cleanup } = await getPlatformDefaults();
		await runOn(
			placement.target,
			launchRunnerScript({
				jobId: job.id,
				repo: job.repo,
				jitConfig,
				cpus: settings.cpus,
				memoryGb: settings.memoryGb,
				runnerImage: settings.runnerImage,
				dockerImage: settings.dockerImage,
				cacheVolume,
				policy: cleanup,
			}),
		);
		const launchedAt = new Date().toISOString();
		await patchCiJob(job.id, (j) =>
			j.status === "starting"
				? { status: "waiting", launchedAt }
				: { launchedAt },
		);
	} catch (error) {
		await teardown({ id: job.id, target: placement.target });
		const reason = describe(error);
		await patchCiJob(job.id, (j) =>
			j.status !== "starting"
				? null
				: attempt >= MAX_ATTEMPTS
					? {
							status: "error",
							reason,
							finishedAt: new Date().toISOString(),
						}
					: {
							status: "queued",
							reason: `Retrying: ${reason}`,
							target: null,
							targetName: null,
							runnerName: null,
							cacheVolume: null,
						},
		);
	}
};

const shared = globalThis as unknown as {
	__abhashCiPump?: Map<string, { running: boolean; again: boolean }>;
	__abhashCiTimer?: ReturnType<typeof setInterval>;
};
shared.__abhashCiPump ??= new Map();
const pumpState = shared.__abhashCiPump;

/** Starts runners for queued jobs, oldest first, while there is room. */
export const pumpCiQueue = async (organizationId: string): Promise<void> => {
	const state = pumpState.get(organizationId) ?? {
		running: false,
		again: false,
	};
	pumpState.set(organizationId, state);
	if (state.running) {
		state.again = true;
		return;
	}
	state.running = true;
	try {
		do {
			state.again = false;
			await pumpOnce(organizationId);
		} while (state.again);
	} catch (error) {
		console.error(`[ci] queue for ${organizationId} failed`, error);
	} finally {
		state.running = false;
	}
};

const pumpOnce = async (organizationId: string) => {
	const settings = await getCiSettings(organizationId);
	const queued = (await listCiJobs(organizationId))
		.filter((j) => j.status === "queued")
		.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
	for (const job of queued) {
		if (!settings.enabled) {
			await patchCiJob(job.id, {
				status: "skipped",
				reason: "CI runners were turned off",
				finishedAt: new Date().toISOString(),
			});
			continue;
		}
		if (Date.now() - Date.parse(job.queuedAt) > QUEUE_LIMIT_MS) {
			await patchCiJob(job.id, {
				status: "expired",
				reason: "No server had room for a day",
				finishedAt: new Date().toISOString(),
			});
			continue;
		}
		const candidates = await ciCandidates(
			organizationId,
			settings,
			await listCiJobs(),
		);
		const choice = pickCiTarget({
			candidates,
			maxPerServer: settings.maxPerServer,
			maxTotal: settings.maxTotal,
		});
		if ("wait" in choice) {
			if (job.reason !== choice.wait)
				await patchCiJob(job.id, { reason: choice.wait });
			// First in, first out: a later job must not take the slot this one waits for.
			return;
		}
		await launch(job, choice, settings);
	}
};

export type WebhookResult = { status: number; message: string };

/** Handles a `workflow_job` webhook for an installation. */
export const handleWorkflowJob = async (
	githubId: string,
	payload: WorkflowJobPayload,
): Promise<WebhookResult> => {
	const workflowJob = payload.workflow_job;
	const repo = payload.repository?.full_name;
	if (!workflowJob || !repo)
		return { status: 400, message: "Not a workflow job event" };
	const provider = await providerById(githubId);
	if (!provider) return { status: 400, message: "Unknown GitHub connection" };
	const organizationId = provider.gitProvider.organizationId;
	// History is a side record: a failure there must not stop a runner launch.
	await recordWorkflowJob(githubId, organizationId, payload).catch((error) =>
		console.error("[ci] recording the workflow job failed", error),
	);
	const settings = await getCiSettings(organizationId);
	const repoSettings = await getCiRepo(organizationId, repo);

	let fromFork: boolean | null = false;
	if (
		payload.action === "queued" &&
		settings.enabled &&
		!repoSettings.allowForks &&
		wantsDokployRunner(workflowJob.labels)
	) {
		fromFork = await runFromFork(provider, repo, workflowJob.run_id);
	}
	const blocked =
		payload.action === "queued" &&
		settings.enabled &&
		wantsDokployRunner(workflowJob.labels) &&
		(await workflowBlocked(organizationId, githubId, repo, workflowJob.run_id));

	const decision = decideWorkflowJob({
		payload,
		settings,
		repo: repoSettings,
		fromFork,
		workflowBlocked: blocked,
	});
	const jobId = String(workflowJob.id);
	const now = new Date().toISOString();
	const base = {
		id: jobId,
		organizationId,
		githubId,
		repo,
		runId: workflowJob.run_id,
		workflow: workflowJob.workflow_name ?? null,
		name: workflowJob.name ?? null,
		branch: workflowJob.head_branch ?? null,
		url: workflowJob.html_url ?? null,
		target: null,
		targetName: null,
		runnerName: null,
		cacheVolume: null,
		attempts: 0,
		queuedAt: now,
		launchedAt: null,
		startedAt: null,
		finishedAt: null,
	} satisfies Omit<CiJob, "status" | "reason">;

	switch (decision.kind) {
		case "ignore":
			return { status: 200, message: decision.reason };
		case "skip":
			await insertCiJob({
				...base,
				status: "skipped",
				reason: decision.reason,
				finishedAt: now,
			});
			return { status: 200, message: decision.reason };
		case "queue": {
			const added = await insertCiJob({
				...base,
				status: "queued",
				reason: null,
			});
			void pumpCiQueue(organizationId);
			return {
				status: 200,
				message: added ? "Queued for a Dokploy runner" : "Already queued",
			};
		}
		case "started": {
			const job = decision.runnerName
				? await findCiJobByRunner(decision.runnerName)
				: null;
			if (!job) return { status: 200, message: "Not one of our runners" };
			await patchCiJob(job.id, {
				status: "running",
				startedAt: now,
				workflow: workflowJob.workflow_name ?? job.workflow,
				name: workflowJob.name ?? job.name,
				branch: workflowJob.head_branch ?? job.branch,
				url: workflowJob.html_url ?? job.url,
			});
			return { status: 200, message: "Running" };
		}
		case "finished": {
			const ran = decision.runnerName
				? await findCiJobByRunner(decision.runnerName)
				: null;
			if (ran) {
				await patchCiJob(ran.id, {
					status: decision.status,
					reason: null,
					finishedAt: now,
					workflow: workflowJob.workflow_name ?? ran.workflow,
					name: workflowJob.name ?? ran.name,
					url: workflowJob.html_url ?? ran.url,
				});
				await teardown(ran);
			}
			const asked = await findCiJob(jobId);
			if (asked && asked.id !== ran?.id) {
				if (asked.status === "queued") {
					await patchCiJob(asked.id, {
						status: decision.status === "cancelled" ? "cancelled" : "skipped",
						reason:
							decision.status === "cancelled"
								? "Cancelled before a runner started"
								: "Another runner took this job",
						finishedAt: now,
					});
				} else if (asked.status === "waiting") {
					// Its runner never got a job, and the job it was made for is done.
					await teardown(asked);
					await patchCiJob(asked.id, {
						status: "cancelled",
						reason: "The job finished before this runner picked it up",
						finishedAt: now,
					});
				}
			}
			void pumpCiQueue(organizationId);
			return { status: 200, message: "Finished" };
		}
	}
};

const runFromFork = async (
	provider: ProviderRow,
	repo: string,
	runId: number,
): Promise<boolean | null> => {
	const { owner, name } = splitRepo(repo);
	try {
		const origin = await workflowRunOrigin(provider, owner, name, runId);
		if (!origin.headRepository) return null;
		return origin.headRepository.toLowerCase() !== repo.toLowerCase();
	} catch {
		return null;
	}
};

/** Stops runners that ran too long, sat idle or vanished, then refills slots. */
export const sweepCiJobs = async (): Promise<void> => {
	const jobs = await listCiJobs();
	const now = Date.now();
	const settingsCache = new Map<string, CiSettings>();
	const settingsFor = async (organizationId: string) => {
		const hit = settingsCache.get(organizationId);
		if (hit) return hit;
		const value = await getCiSettings(organizationId);
		settingsCache.set(organizationId, value);
		return value;
	};

	const byTarget = new Map<string, CiJob[]>();
	for (const job of jobs) {
		if (!job.target || (job.status !== "waiting" && job.status !== "running"))
			continue;
		byTarget.set(job.target, [...(byTarget.get(job.target) ?? []), job]);
	}

	for (const [target, list] of byTarget) {
		const present = await runOn(target, listCiContainersScript())
			.then(({ stdout }) => parseCiContainers(stdout))
			.catch(() => null);
		for (const job of list) {
			const settings = await settingsFor(job.organizationId);
			const since = (iso: string | null) => (iso ? now - Date.parse(iso) : 0);
			let stop: { status: CiJobStatus; reason: string } | null = null;
			if (
				job.status === "running" &&
				since(job.startedAt) > settings.timeoutMinutes * 60_000
			) {
				stop = {
					status: "failed",
					reason: `Stopped after ${settings.timeoutMinutes} minutes`,
				};
			} else if (
				job.status === "waiting" &&
				since(job.launchedAt) > IDLE_LIMIT_MS
			) {
				stop = {
					status: "cancelled",
					reason: "No job reached the runner within 15 minutes",
				};
			} else if (
				present &&
				!present.get(job.id)?.has("runner") &&
				since(job.launchedAt) > MISSING_GRACE_MS
			) {
				stop = {
					status: "error",
					reason: "The runner stopped before GitHub reported a result",
				};
			}
			if (!stop) continue;
			await teardown(job);
			await patchCiJob(job.id, (j) =>
				isActive(j.status)
					? { ...stop, finishedAt: new Date().toISOString() }
					: null,
			);
		}
	}

	const orgs = new Set(
		jobs.filter((j) => j.status === "queued").map((j) => j.organizationId),
	);
	for (const organizationId of orgs) await pumpCiQueue(organizationId);
};

/**
 * Removes CI containers no active job owns (a crash mid-launch, a restart)
 * and prunes per-repository caches on every server CI may use.
 */
export const maintainCiServers = async (): Promise<void> => {
	const jobs = await listCiJobs();
	const { cleanup, helperImage } = await getPlatformDefaults();
	const targets = new Set<string>();
	for (const organizationId of new Set(jobs.map((j) => j.organizationId))) {
		const settings = await getCiSettings(organizationId);
		for (const id of settings.servers) targets.add(id);
	}
	const owned = new Set(
		jobs.filter((j) => isActive(j.status)).map((j) => j.id),
	);
	for (const target of targets) {
		try {
			const { stdout } = await runOn(target, listCiContainersScript());
			for (const id of parseCiContainers(stdout).keys()) {
				if (!owned.has(id)) await teardown({ id, target });
			}
			await runOn(target, cachePruneScript({ policy: cleanup, helperImage }));
		} catch (error) {
			console.error(`[ci] maintenance on ${target} failed: ${describe(error)}`);
		}
	}
};

/** Removes one repository's cache on every server CI may use. */
export const clearRepoCache = async (
	organizationId: string,
	repo: string,
): Promise<{ removed: number; busy: number; unreachable: number }> => {
	const settings = await getCiSettings(organizationId);
	const volume = cacheVolumeName(repo);
	const results = await Promise.all(
		settings.servers.map(async (target) => {
			try {
				const { stdout } = await runOn(target, clearCacheScript(volume));
				return stdout.trim();
			} catch {
				return "unreachable";
			}
		}),
	);
	return {
		removed: results.filter((r) => r === "removed").length,
		busy: results.filter((r) => r === "busy").length,
		unreachable: results.filter((r) => r === "unreachable").length,
	};
};

/** Puts runners that were mid-launch when Dokploy stopped back in the queue. */
const recoverInterrupted = async () => {
	for (const job of await listCiJobs()) {
		if (job.status !== "starting") continue;
		await teardown(job);
		await patchCiJob(job.id, {
			status: "queued",
			reason: "Dokploy restarted while starting the runner",
			target: null,
			targetName: null,
			runnerName: null,
			cacheVolume: null,
		});
	}
};

export const startCiRunners = (): void => {
	if (shared.__abhashCiTimer) return;
	let tick = 0;
	const loop = async () => {
		try {
			if (tick === 0) await recoverInterrupted();
			await sweepCiJobs();
			if (tick % 60 === 5) await maintainCiServers();
			if (tick % 60 === 10) await cleanupCiLogs();
		} catch (error) {
			console.error("[ci] sweep failed", error);
		}
		tick++;
	};
	void loop();
	shared.__abhashCiTimer = setInterval(() => void loop(), 60_000);
	shared.__abhashCiTimer.unref?.();
};
