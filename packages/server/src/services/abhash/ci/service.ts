import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "../../../db";
import { github, server } from "../../../db/schema";
import { execAsync, execAsyncRemote } from "../../../utils/process/execAsync";
import { getHostRoles, getPressure, HOST_TARGET } from "../builds/placement";
import {
	generateJitConfig,
	runnerBusy,
	workflowRunOrigin,
} from "../github/hub";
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
import {
	alertRunnerNeverStarted,
	cleanupCiLogs,
	recordWorkflowJob,
	repoSecretValues,
} from "./history";
import { pickRuntime } from "./isolation";
import {
	attributeRunner,
	type CiJob,
	findCiJob,
	findCiJobByRunner,
	insertCiJob,
	listCiJobs,
	patchCiJob,
	patchCiJobByRunner,
} from "./jobs";
import { maskLiveLog } from "./log-store";
import { macLaunchScript, macSweepScript } from "./mac-runner";
import {
	getMemoryProfiles,
	type MemoryProfiles,
	parsePeak,
	planMemoryGb,
	profileKey,
	recordPeak,
} from "./memory-profile";
import {
	ALERT_AFTER_TRIES,
	afterWait,
	type CiCandidate,
	FINISHED_FIRST_REASON,
	freeSlotFor,
	pickCiTarget,
	RUNNER_GONE_REASON,
	repoLimitReason,
	retryDelayMs,
	startVerdict,
	sweepVerdict,
	TAKEN_REASON,
	warmPoolDelta,
} from "./placement";
import { shouldRequeue } from "./poll";
import {
	type CiCacheReport,
	cachePruneScript,
	cacheVolumeName,
	ciNames,
	clearActionsCacheScript,
	clearCacheScript,
	idleWarmSlots,
	keepForDebugScript,
	launchRunnerScript,
	listCiContainersScript,
	listCiLeftoversScript,
	liveLogScript,
	parkScript,
	parseCacheReport,
	parseCiContainers,
	parseCiLeftovers,
	parseCiSlots,
	peakScript,
	pullImagesScript,
	teardownScript,
	warmSlotId,
	warmSlotScript,
} from "./runner";
import {
	type CiRepoSettings,
	type CiSettings,
	getCiRepo,
	getCiSettings,
	repoKey,
} from "./settings";
import {
	type CiSize,
	parseCiSize,
	parseServerShape,
	type ServerShape,
	SHAPE_PROBE,
} from "./sizes";
import { runPassWithWatchdog, StalePassError, type Step } from "./watchdog";

/** Back in the queue after a runner didn't start, with a wait before the next try. */
const requeueAfterFailedStart = (
	j: Pick<CiJob, "attempts">,
	reason: string,
): Partial<CiJob> => {
	const wait = retryDelayMs(j.attempts);
	return {
		status: "queued",
		reason: `Retrying in ${wait < 60_000 ? `${wait / 1000} s` : `${wait / 60_000} min`} (try ${j.attempts} didn't start): ${reason}`,
		retryAfter: new Date(Date.now() + wait).toISOString(),
		launchedAt: null,
		target: null,
		targetName: null,
		runnerName: null,
		cacheVolume: null,
		slot: null,
	};
};

// GitHub drops a job that no runner picked up within a day.
const QUEUE_LIMIT_MS = 24 * 60 * 60_000;
const SHAPE_TTL_MS = 60 * 60_000;
const WARM_STARTS_PER_PASS = 2;

const isActive = (status: CiJobStatus) => ACTIVE_STATUSES.includes(status);

const slotOf = (job: Pick<CiJob, "id" | "slot">) => job.slot ?? job.id;

const isKept = (job: Pick<CiJob, "keptUntil">, now = Date.now()) =>
	!!job.keptUntil && Date.parse(job.keptUntil) > now;

const isParked = (job: Pick<CiJob, "parkedUntil">, now = Date.now()) =>
	!!job.parkedUntil && Date.parse(job.parkedUntil) > now;

/** Memory planned for a job at its peak: what it used before, else a guess. */
const plannedGb = (job: CiJob, settings: CiSettings) =>
	job.planGb ?? jobSize(job, settings).memoryGb;

/**
 * Jobs started this recently may not have reached their peak yet, so the
 * free-memory check counts them at their plan instead of what they use now.
 */
const RAMP_UP_MS = 3 * 60_000;

const runOn = (target: string, script: string) =>
	target === HOST_TARGET ? execAsync(script) : execAsyncRemote(target, script);

/** A launch that hangs (a daemon that never answers) fails instead of blocking the queue. */
const LAUNCH_LIMIT_MS = 5 * 60_000;
const launchWithin = (target: string, script: string) => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		runOn(target, script),
		new Promise<never>((_, reject) => {
			timer = setTimeout(
				() => reject(new Error("Starting the runner took over 5 minutes")),
				LAUNCH_LIMIT_MS,
			);
		}),
	]).finally(() => clearTimeout(timer));
};

const describe = (error: unknown) => {
	const stderr = (error as { stderr?: string })?.stderr?.trim();
	const lastLine = stderr?.split("\n").filter(Boolean).pop();
	const message = error instanceof Error ? error.message : String(error);
	return (lastLine || message).slice(0, 300);
};

const teardown = async (job: Pick<CiJob, "id" | "target" | "slot">) => {
	if (!job.target) return;
	await runOn(job.target, teardownScript(slotOf(job))).catch((error) =>
		console.error(`[ci] teardown of job ${job.id} failed: ${describe(error)}`),
	);
};

const shapeCache = new Map<string, { at: number; value: ServerShape | null }>();

/** CPU architecture, cores and memory of a server, cached for an hour. */
export const getServerShape = async (
	target: string,
): Promise<ServerShape | null> => {
	const hit = shapeCache.get(target);
	if (hit && Date.now() - hit.at < SHAPE_TTL_MS) return hit.value;
	const value = await runOn(target, SHAPE_PROBE)
		.then(({ stdout }) => parseServerShape(stdout))
		.catch(() => null);
	shapeCache.set(target, { at: Date.now(), value });
	return value;
};

const jobSize = (job: Pick<CiJob, "labels">, settings: CiSettings): CiSize => {
	const size = parseCiSize(job.labels, settings);
	return "error" in size
		? { ...settings, arch: null, platform: "linux", labels: [], label: null }
		: size;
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

/**
 * Every server that takes builds, plus the Macs added for macOS jobs, with
 * their load and running CI jobs.
 */
export const ciTargets = async (
	organizationId: string,
	jobs: CiJob[],
	macs: string[] = [],
	only?: string[],
): Promise<CiCandidate[]> => {
	const roles = await getHostRoles();
	const rows = await db.query.server.findMany({
		where: and(
			eq(server.organizationId, organizationId),
			eq(server.serverStatus, "active"),
			isNotNull(server.sshKeyId),
		),
		columns: { serverId: true, name: true, serverType: true },
	});
	const all = [
		...(roles.build ? [{ id: HOST_TARGET, name: "This server" }] : []),
		...rows
			.filter((r) => r.serverType !== "deploy" || macs.includes(r.serverId))
			.map((r) => ({ id: r.serverId, name: r.name })),
	].filter((c) => !only || only.includes(c.id));
	return Promise.all(
		all.map(async (c) => ({
			...c,
			pressure: await getPressure(c.id),
			shape: await getServerShape(c.id),
			running: jobs.filter((j) => isActive(j.status) && j.target === c.id)
				.length,
		})),
	);
};

/** The servers this organization lets run CI; only Macs for macOS jobs. */
export const ciCandidates = async (
	organizationId: string,
	settings: Pick<CiSettings, "servers" | "macServers">,
	jobs: CiJob[],
	platform: CiSize["platform"] = "linux",
): Promise<CiCandidate[]> => {
	const allowed = platform === "macos" ? settings.macServers : settings.servers;
	// Probe only the servers this job may use: a slow Mac must not hold up
	// a Linux job, and the other way round.
	return ciTargets(organizationId, jobs, settings.macServers, allowed);
};

/** Slots no job record holds: neither running, starting nor kept for debugging. */
const takenSlots = (jobs: CiJob[]) =>
	new Set(
		jobs
			.filter((j) => isActive(j.status) || isKept(j) || !!j.parkedUntil)
			.map((j) => slotOf(j)),
	);

/**
 * A finished job of the same repository whose Docker daemon is parked on
 * this server and may be taken over, newest first.
 */
const parkedFor = (
	jobs: CiJob[],
	job: Pick<CiJob, "organizationId" | "repo">,
	target?: string,
): CiJob | null =>
	jobs
		.filter(
			(j) =>
				isParked(j) &&
				j.organizationId === job.organizationId &&
				repoKey(j.repo) === repoKey(job.repo) &&
				!!j.target &&
				(!target || j.target === target),
		)
		.sort((a, b) =>
			(b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""),
		)[0] ?? null;

const findWarmSlot = async (
	target: string,
	organizationId: string,
): Promise<string | null> => {
	const { stdout } = await runOn(target, listCiContainersScript());
	const idle = idleWarmSlots(
		parseCiSlots(stdout),
		organizationId,
		takenSlots(await listCiJobs()),
	);
	return idle[0] ?? null;
};

const launch = async (
	job: CiJob,
	placement: { target: string; name: string },
	settings: CiSettings,
	repoSettings: CiRepoSettings,
	size: CiSize,
	step: Step,
	planGb: number,
) => {
	const attempt = job.attempts + 1;
	const runnerName = `dokploy-${job.id}-${attempt}`;
	const volume = cacheVolumeName(job.repo);
	const busy = (await listCiJobs()).some(
		(j) =>
			j.id !== job.id &&
			isActive(j.status) &&
			j.target === placement.target &&
			j.cacheVolume === volume,
	);
	const mac = size.platform === "macos";
	const choice = mac
		? { runtime: null, dind: false, note: null }
		: pickRuntime(
				settings.isolation,
				await getServerShape(placement.target),
				placement.name,
			);
	// The newest parked daemon of this repository on this server: the job
	// takes it over, with its images, build cache and the repository cache
	// it may hold, instead of starting a daemon of its own.
	const parked =
		!mac && choice.dind && !choice.runtime && settings.reuseMinutes > 0
			? parkedFor(await listCiJobs(), job, placement.target)
			: null;
	const reused = parked
		? await patchCiJob(parked.id, (j) =>
				isParked(j) ? { parkedUntil: null } : null,
			)
		: null;
	const reuseSlot = reused ? slotOf(reused) : null;
	// Two Docker daemons can't share one data root, so a second job of the
	// same repository on the same server starts without the cache.
	const cacheVolume = reused
		? (reused.cacheVolume ?? null)
		: !mac && choice.dind && settings.cache && !repoSettings.noCache && !busy
			? volume
			: null;
	// A warm runner was started at the default size with plain Docker, so
	// only those jobs take one.
	const warmSlot =
		!reuseSlot &&
		settings.warmRunners > 0 &&
		repoSettings.warm &&
		!size.label &&
		size.platform === "linux" &&
		!choice.runtime
			? await findWarmSlot(placement.target, job.organizationId).catch(
					() => null,
				)
			: null;
	const coldSlot =
		warmSlot || reuseSlot
			? null
			: freeSlotFor(
					job.id,
					attempt,
					takenSlots((await listCiJobs()).filter((j) => j.id !== job.id)),
				);
	// A pass given up by the watchdog stops here, and the claim only takes a
	// job that is still queued, so a late pass never overwrites a newer one.
	step(`job ${job.id}: claiming a runner slot`);
	const claimed = await patchCiJob(job.id, (j) =>
		j.status !== "queued"
			? null
			: {
					status: "starting",
					// Overwritten once the runner runs; until then it dates the launch.
					launchedAt: new Date().toISOString(),
					target: placement.target,
					targetName: placement.name,
					runnerName,
					cacheVolume,
					slot: reuseSlot ?? warmSlot ?? coldSlot,
					attempts: attempt,
					reason: null,
					retryAfter: null,
					planGb,
				},
	);
	if (!claimed) {
		// The parked daemon was taken for nothing; it goes back to waiting.
		if (reused)
			await patchCiJob(reused.id, {
				parkedUntil: new Date(
					Date.now() + settings.reuseMinutes * 60_000,
				).toISOString(),
			});
		return;
	}
	try {
		const provider = await providerById(job.githubId);
		if (!provider)
			throw new Error("The GitHub connection for this job is gone");
		const { owner, name } = splitRepo(job.repo);
		const jitConfig = await generateJitConfig(provider, owner, name, {
			name: runnerName,
			labels: [...new Set([...RUNNER_LABELS, ...size.labels])],
		});
		const { cleanup } = await getPlatformDefaults();
		step(`job ${job.id}: starting the runner on ${placement.name}`);
		await launchWithin(
			placement.target,
			mac
				? macLaunchScript({ jobId: job.id, jitConfig })
				: launchRunnerScript({
						jobId: job.id,
						repo: job.repo,
						jitConfig,
						cpus: size.cpus,
						memoryGb: size.memoryGb,
						runnerImage: settings.runnerImage,
						dockerImage: settings.dockerImage,
						cacheVolume,
						stickyVolume:
							settings.cache && !repoSettings.noCache ? volume : null,
						policy: cleanup,
						warmSlot,
						reuseSlot,
						slot: coldSlot,
						actionsCache: settings.actionsCache
							? { maxGb: settings.actionsCacheGb }
							: null,
						runtime: choice.runtime,
						dind: choice.dind,
						kvm: size.platform === "android",
					}),
		);
		const launchedAt = new Date().toISOString();
		// By runner, not job id: the runner may already run another job and
		// its record may have moved there.
		await patchCiJobByRunner(runnerName, (j) =>
			j.status === "starting"
				? { status: "waiting", launchedAt, reason: choice.note }
				: { launchedAt },
		);
	} catch (error) {
		const holder = await findCiJobByRunner(runnerName);
		// A launch can time out after the runner came up and took a job;
		// that job keeps its runner.
		if (holder && holder.status !== "starting") return;
		await teardown({
			id: job.id,
			slot: reuseSlot ?? warmSlot ?? coldSlot,
			target: placement.target,
		});
		const reason = describe(error);
		// Never given up: GitHub keeps the job queued, so Dokploy keeps trying,
		// later each time, while the jobs behind it go first. A parked daemon
		// that turned out dead costs no wait: the next try starts a fresh one.
		const requeued = await patchCiJobByRunner(runnerName, (j) =>
			j.status !== "starting"
				? null
				: reuseSlot
					? {
							...requeueAfterFailedStart(j, reason),
							reason: `Starting a fresh runner: the parked one failed (${reason})`,
							retryAfter: null,
						}
					: requeueAfterFailedStart(j, reason),
		);
		if (requeued?.attempts === ALERT_AFTER_TRIES)
			await alertRunnerNeverStarted(requeued, reason).catch((alertError) =>
				console.error(
					`[ci] alert for job ${job.id} failed: ${describe(alertError)}`,
				),
			);
		if (error instanceof StalePassError) throw error;
	}
};

/**
 * Tops each CI server up to the wanted number of warm runners, or removes
 * the extra ones after the setting went down.
 */
const replenishWarmPool = async (
	organizationId: string,
	settings: CiSettings,
	step: Step,
) => {
	const jobs = await listCiJobs();
	const taken = takenSlots(jobs);
	for (const target of settings.servers) {
		try {
			step(`warm runners on ${target}: listing`);
			const { stdout } = await runOn(target, listCiContainersScript());
			const idle = idleWarmSlots(parseCiSlots(stdout), organizationId, taken);
			const delta = warmPoolDelta({
				wanted: settings.enabled ? settings.warmRunners : 0,
				idle: idle.length,
				running: jobs.filter((j) => isActive(j.status) && j.target === target)
					.length,
				maxPerServer: settings.maxPerServer,
			});
			for (const slot of idle.slice(0, Math.max(0, -delta))) {
				step(`warm runners on ${target}: removing ${slot}`);
				await runOn(target, teardownScript(slot));
			}
			for (let i = 0; i < Math.min(delta, WARM_STARTS_PER_PASS); i++) {
				step(`warm runners on ${target}: starting one`);
				const slot = warmSlotId();
				try {
					await runOn(
						target,
						warmSlotScript({
							slot,
							organizationId,
							cpus: settings.cpus,
							memoryGb: settings.memoryGb,
							dockerImage: settings.dockerImage,
						}),
					);
				} catch (error) {
					await runOn(target, teardownScript(slot)).catch(() => {});
					throw error;
				}
			}
		} catch (error) {
			if (error instanceof StalePassError) throw error;
			console.error(
				`[ci] warm runners on ${target} failed: ${describe(error)}`,
			);
		}
	}
};

const shared = globalThis as unknown as {
	__abhashCiPump?: Map<string, { running: boolean; again: boolean }>;
	__abhashCiTimer?: ReturnType<typeof setInterval>;
};
shared.__abhashCiPump ??= new Map();
const pumpState = shared.__abhashCiPump;

/**
 * One step of a pump pass may take this long. A runner launch is capped at
 * five minutes, so anything longer is a call that will never return.
 */
const PUMP_STEP_LIMIT_MS = 7 * 60_000;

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
			const outcome = await runPassWithWatchdog(
				`queue pump for ${organizationId}`,
				PUMP_STEP_LIMIT_MS,
				(step) => pumpOnce(organizationId, step),
			);
			// A stuck pass is given up; run a fresh one so the queue moves.
			if (!outcome.ok) state.again = true;
		} while (state.again);
	} catch (error) {
		console.error(`[ci] queue for ${organizationId} failed`, error);
	} finally {
		state.running = false;
	}
};

const pumpOnce = async (organizationId: string, step: Step) => {
	step("reading settings and the queue");
	const settings = await getCiSettings(organizationId);
	const queued = (await listCiJobs(organizationId))
		.filter((j) => j.status === "queued")
		.sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
	// The oldest job that had to wait this pass; smaller jobs may pass it for a while.
	let firstWaitingQueuedAt: string | null = null;
	// Memory set aside for the oldest job that waited past its grace.
	let heldGb = 0;
	let profiles: MemoryProfiles | null = null;
	for (const job of queued) {
		step(`job ${job.id}: checking`);
		if (!settings.enabled) {
			await patchCiJob(job.id, {
				status: "skipped",
				reason: "CI runners were turned off",
				finishedAt: new Date().toISOString(),
			});
			continue;
		}
		if (
			Date.now() - Date.parse(job.queuedAt) >
			Math.min(QUEUE_LIMIT_MS, settings.queueTimeoutMinutes * 60_000)
		) {
			await patchCiJob(job.id, {
				status: "expired",
				reason: `No runner started within ${settings.queueTimeoutMinutes} minutes`,
				finishedAt: new Date().toISOString(),
			});
			await alertRunnerNeverStarted(
				job,
				`No runner started within ${settings.queueTimeoutMinutes} minutes`,
			).catch((error) =>
				console.error(
					`[ci] alert for job ${job.id} failed: ${describe(error)}`,
				),
			);
			continue;
		}
		// A job whose runner didn't start waits out its backoff here, so the
		// jobs queued behind it still get their turn.
		if (job.retryAfter && Date.parse(job.retryAfter) > Date.now()) continue;
		const all = await listCiJobs();
		const repoSettings = await getCiRepo(organizationId, job.repo);
		const repoWait = repoLimitReason({
			repo: job.repo,
			limit: repoSettings.maxConcurrent,
			running: all.filter(
				(j) =>
					j.organizationId === organizationId &&
					isActive(j.status) &&
					repoKey(j.repo) === repoKey(job.repo),
			).length,
		});
		if (repoWait) {
			if (job.reason !== repoWait)
				await patchCiJob(job.id, { reason: repoWait });
			// Only this repository is at its limit; other repositories may go.
			continue;
		}
		const size = jobSize(job, settings);
		profiles ??= await getMemoryProfiles(organizationId).catch(() => ({}));
		const plan = planMemoryGb(
			profiles[profileKey(job.repo, job.name)],
			size.memoryGb,
		);
		step(`job ${job.id}: probing the CI servers`);
		const now = Date.now();
		const candidates = (
			await ciCandidates(organizationId, settings, all, size.platform)
		).map((c) => {
			const here = all.filter((j) => isActive(j.status) && j.target === c.id);
			const rampingGb = here
				.filter(
					(j) => !j.launchedAt || now - Date.parse(j.launchedAt) < RAMP_UP_MS,
				)
				.reduce((sum, j) => sum + plannedGb(j, settings), 0);
			const freeGb =
				c.shape?.memoryGb && c.pressure
					? c.shape.memoryGb * (1 - c.pressure.memPercent / 100)
					: null;
			const reservedGb =
				here.reduce((sum, j) => sum + plannedGb(j, settings), 0) + heldGb;
			return {
				...c,
				reservedGb,
				availableGb: freeGb === null ? null : freeGb - rampingGb - heldGb,
			};
		});
		const choice = pickCiTarget({
			candidates,
			maxPerServer: settings.maxPerServer,
			maxTotal: settings.maxTotal,
			size,
			planGb: plan.gb,
			prefer:
				settings.reuseMinutes > 0
					? (parkedFor(all, job)?.target ?? null)
					: null,
		});
		if ("refuse" in choice) {
			await patchCiJob(job.id, {
				status: "skipped",
				reason: choice.refuse,
				finishedAt: new Date().toISOString(),
			});
			continue;
		}
		if ("wait" in choice) {
			if (job.reason !== choice.wait)
				await patchCiJob(job.id, { reason: choice.wait });
			firstWaitingQueuedAt ??= job.queuedAt;
			// Out of slots, nothing else fits either. Waiting for memory, a
			// smaller job may go first; once the oldest waiter's grace is over,
			// only into the memory left beside its share.
			const next = afterWait({
				backfill: choice.backfill === true,
				firstWaitingQueuedAt,
			});
			if (next === "stop") break;
			if (next === "reserve" && heldGb === 0) heldGb = plan.gb;
			continue;
		}
		step(`job ${job.id}: starting a runner on ${choice.name}`);
		await launch(job, choice, settings, repoSettings, size, step, plan.gb);
	}
	if (settings.warmRunners > 0) {
		step("topping up warm runners");
		await replenishWarmPool(organizationId, settings, step);
	}
};

export type WebhookResult = { status: number; message: string };

/**
 * Handles a `workflow_job` webhook for an installation. The poller feeds
 * jobs it found through the API in here too, with the run's head repository
 * it already has, so it doesn't ask GitHub for it a second time.
 */
export const handleWorkflowJob = async (
	githubId: string,
	payload: WorkflowJobPayload,
	known?: {
		headRepository: string | null;
		/**
		 * The poller saw the job still queued on GitHub after Dokploy closed
		 * its record. Webhooks never set it: a late redelivery must not
		 * reopen a finished job.
		 */
		requeue?: boolean;
	},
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
		fromFork = known
			? forkFromHead(known.headRepository, repo)
			: await runFromFork(provider, repo, workflowJob.run_id);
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
		labels: (workflowJob.labels ?? []).map((l) => l.toLowerCase()),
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
			const reopened =
				!added && known?.requeue
					? await patchCiJob(jobId, (j) =>
							shouldRequeue(j, Date.now())
								? {
										status: "queued",
										reason: REQUEUED_REASON,
										target: null,
										targetName: null,
										runnerName: null,
										cacheVolume: null,
										slot: null,
										keptUntil: null,
										launchedAt: null,
										startedAt: null,
										finishedAt: null,
									}
								: null,
						)
					: null;
			void pumpCiQueue(organizationId);
			return {
				status: 200,
				message: added
					? "Queued for a Dokploy runner"
					: reopened
						? "Queued again: GitHub still had it queued"
						: "Already queued",
			};
		}
		case "started": {
			if (decision.runnerName) await moveRunnerTo(decision.runnerName, base);
			const job = decision.runnerName
				? await findCiJobByRunner(decision.runnerName)
				: null;
			if (!job) return { status: 200, message: "Not one of our runners" };
			// The poller and the webhook can both report the start, and a late
			// report must not move a finished job back to running.
			await patchCiJob(job.id, (j) =>
				j.status === "starting" || j.status === "waiting"
					? {
							status: "running",
							startedAt: now,
							workflow: workflowJob.workflow_name ?? j.workflow,
							name: workflowJob.name ?? j.name,
							branch: workflowJob.head_branch ?? j.branch,
							url: workflowJob.html_url ?? j.url,
						}
					: null,
			);
			return { status: 200, message: "Running" };
		}
		case "finished": {
			// A start we never heard about: the result belongs to the job the
			// runner ran, not to the job it was started for.
			if (decision.runnerName) await moveRunnerTo(decision.runnerName, base);
			const ran = decision.runnerName
				? await findCiJobByRunner(decision.runnerName)
				: null;
			// Reported twice (webhook and poller, or a redelivery): the first
			// report already stopped the runner or kept it for debugging. A
			// runner the sweep found gone still takes GitHub's result: with
			// polling, the result can land after the sweep.
			if (ran && (isActive(ran.status) || runnerGone(ran))) {
				// What the job used goes into the plan for its next run.
				if (isActive(ran.status) && jobSize(ran, settings).platform !== "macos")
					await learnPeak(ran, workflowJob.name ?? ran.name);
				const keptUntil =
					decision.status === "failed" &&
					isActive(ran.status) &&
					settings.keepFailedMinutes > 0
						? await keepForDebug(ran, settings)
						: null;
				// Otherwise its daemon stays warm for the next job of the repository.
				const parkedUntil =
					!keptUntil && isActive(ran.status) ? await park(ran, settings) : null;
				await patchCiJob(ran.id, (j) => ({
					// A job the sweep already stopped keeps the reason it gave.
					status: j.status === "timed_out" ? j.status : decision.status,
					reason: j.status === "timed_out" ? j.reason : null,
					finishedAt: now,
					keptUntil,
					parkedUntil,
					workflow: workflowJob.workflow_name ?? ran.workflow,
					name: workflowJob.name ?? ran.name,
					url: workflowJob.html_url ?? ran.url,
				}));
				if (!keptUntil && !parkedUntil) await teardown(ran);
			}
			const asked = await findCiJob(jobId);
			if (asked && asked.id !== ran?.id) {
				if (asked.status === "queued") {
					await patchCiJob(asked.id, {
						status: decision.status === "cancelled" ? "cancelled" : "skipped",
						reason:
							decision.status === "cancelled"
								? "Cancelled before a runner started"
								: TAKEN_REASON,
						finishedAt: now,
					});
				} else if (asked.status === "waiting") {
					// Its runner never got a job, and the job it was made for is done.
					await teardown(asked);
					await patchCiJob(asked.id, {
						status: "cancelled",
						reason: FINISHED_FIRST_REASON,
						finishedAt: now,
					});
				} else if (isActive(asked.status) || runnerGone(asked)) {
					// GitHub finished the job without naming our runner (cancelled
					// before it was assigned, a superseded attempt): our record
					// takes GitHub's result and the containers go.
					await teardown(asked);
					await patchCiJob(asked.id, (j) =>
						isActive(j.status) || runnerGone(j)
							? {
									status: decision.status,
									reason: null,
									finishedAt: now,
								}
							: null,
					);
				}
			}
			void pumpCiQueue(organizationId);
			return { status: 200, message: "Finished" };
		}
	}
};

const REQUEUED_REASON =
	"GitHub still had this job queued; it gets a new runner";

/**
 * Hands the runner to the record of the job GitHub says it runs. The job it
 * was started for gets a runner again, so a swap never leaves a job queued
 * on GitHub without one.
 */
const moveRunnerTo = async (
	runnerName: string,
	base: Omit<CiJob, "status" | "reason">,
) => {
	const { from, requeued } = await attributeRunner({
		runnerName,
		jobId: base.id,
		fresh: { ...base, status: "queued", reason: null },
	});
	if (!from) return;
	console.log(
		`[ci] runner ${runnerName} took job ${base.id} instead of ${from.id}; ${
			requeued ? `${from.id} is queued again` : `${from.id} takes its runner`
		}`,
	);
	if (requeued) void pumpCiQueue(from.organizationId);
};

/** The sweep marked the job failed because its runner exited first. */
const runnerGone = (job: Pick<CiJob, "status" | "reason">) =>
	job.status === "error" && job.reason === RUNNER_GONE_REASON;

const forkFromHead = (
	headRepository: string | null,
	repo: string,
): boolean | null =>
	headRepository ? headRepository.toLowerCase() !== repo.toLowerCase() : null;

const runFromFork = async (
	provider: ProviderRow,
	repo: string,
	runId: number,
): Promise<boolean | null> => {
	const { owner, name } = splitRepo(repo);
	try {
		const origin = await workflowRunOrigin(provider, owner, name, runId);
		return forkFromHead(origin.headRepository, repo);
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
		if (!job.target || !isActive(job.status)) continue;
		byTarget.set(job.target, [...(byTarget.get(job.target) ?? []), job]);
	}

	for (const [target, list] of byTarget) {
		const present = await runOn(target, listCiContainersScript())
			.then(({ stdout }) => parseCiContainers(stdout))
			.catch(() => null);
		for (const job of list) {
			const settings = await settingsFor(job.organizationId);
			const mac = jobSize(job, settings).platform === "macos";
			const roles = present && !mac ? present.get(slotOf(job)) : undefined;
			// A runner that never got its job running gets a fresh one once.
			const start = startVerdict({
				job,
				now,
				maxStarts: Number.POSITIVE_INFINITY,
				startMinutes: settings.startTimeoutMinutes,
				daemonPresent:
					present && !mac && job.status === "waiting" && roles?.has("runner")
						? roles.has("docker") || !usesDaemon(job, settings)
						: null,
			});
			if (start) {
				if (await busyOnGithub(job)) continue;
				await teardown(job);
				const retried = await patchCiJob(job.id, (j) =>
					j.status !== job.status || j.runnerName !== job.runnerName
						? null
						: start.action === "retry"
							? requeueAfterFailedStart(j, start.reason)
							: {
									status: start.status,
									reason: start.reason,
									finishedAt: new Date().toISOString(),
								},
				);
				if (
					retried?.status === "queued" &&
					retried.attempts === ALERT_AFTER_TRIES
				)
					await alertRunnerNeverStarted(retried, start.reason).catch((error) =>
						console.error(
							`[ci] alert for job ${job.id} failed: ${describe(error)}`,
						),
					);
				continue;
			}
			if (job.status === "starting") continue;
			const timeout =
				(await getCiRepo(job.organizationId, job.repo)).timeoutMinutes ??
				settings.timeoutMinutes;
			const stop = sweepVerdict({
				job,
				now,
				timeoutMinutes: timeout,
				// A Mac runs the runner natively, so Docker can't see it.
				runnerPresent: present && !mac ? !!roles?.has("runner") : null,
			});
			if (!stop) continue;
			if (job.status === "waiting" && (await busyOnGithub(job))) continue;
			await teardown(job);
			await patchCiJob(job.id, (j) =>
				isActive(j.status) && j.runnerName === job.runnerName
					? { ...stop, finishedAt: new Date().toISOString() }
					: null,
			);
		}
	}

	for (const job of jobs) {
		if (!job.keptUntil || isKept(job, now)) continue;
		await teardown(job);
		await patchCiJob(job.id, { keptUntil: null });
	}

	// Parked daemons nobody took within the reuse window go. The record is
	// cleared first, so a launch taking the daemon right now wins or loses
	// cleanly.
	for (const job of jobs) {
		if (!job.parkedUntil) continue;
		const settings = await settingsFor(job.organizationId);
		if (settings.reuseMinutes > 0 && isParked(job, now)) continue;
		const released = await patchCiJob(job.id, (j) =>
			j.parkedUntil === job.parkedUntil ? { parkedUntil: null } : null,
		);
		if (released) await teardown(job);
	}

	await removeOrphans().catch((error) =>
		console.error(`[ci] orphan cleanup failed: ${describe(error)}`),
	);

	// Every organization with jobs gets a pass, which also refills warm runners.
	const orgs = new Set(jobs.map((j) => j.organizationId));
	for (const organizationId of orgs) await pumpCiQueue(organizationId);
};

/**
 * Whether GitHub has a runner that looks idle here working on a job. It
 * may have taken another job than the one it was started for, and the
 * start of that job hasn't reached us yet: the runner stays, and the
 * webhook or the poller moves it to the right record.
 */
const busyOnGithub = async (job: CiJob): Promise<boolean> => {
	if (!job.runnerName) return false;
	if (job.status !== "starting" && job.status !== "waiting") return false;
	const provider = await providerById(job.githubId);
	if (!provider) return false;
	const { owner, name } = splitRepo(job.repo);
	const busy = await runnerBusy(provider, owner, name, job.runnerName);
	if (busy)
		console.log(
			`[ci] runner ${job.runnerName} is busy on GitHub; keeping it for now`,
		);
	return busy === true;
};

/** Whether a job's runner has its own Docker daemon next to it. */
const usesDaemon = (job: CiJob, settings: CiSettings) =>
	settings.isolation === "docker" &&
	jobSize(job, settings).platform !== "macos";

/** Servers and Macs CI may use, and which organizations keep warm runners. */
const ciFleet = async (jobs: CiJob[]) => {
	const targets = new Set<string>();
	const macs = new Set<string>();
	const wantsWarm = new Set<string>();
	const settingsByOrg = new Map<string, CiSettings>();
	for (const organizationId of new Set(jobs.map((j) => j.organizationId))) {
		const settings = await getCiSettings(organizationId);
		settingsByOrg.set(organizationId, settings);
		for (const id of settings.servers) targets.add(id);
		for (const id of settings.macServers) macs.add(id);
		if (settings.enabled && settings.warmRunners > 0)
			wantsWarm.add(organizationId);
	}
	return { targets, macs, wantsWarm, settingsByOrg };
};

const shared2 = globalThis as unknown as {
	__abhashCiLeftovers?: Map<string, Set<string>>;
	__abhashCiCacheReport?: Map<string, CiServerStorage>;
};
shared2.__abhashCiLeftovers ??= new Map();
shared2.__abhashCiCacheReport ??= new Map();
const leftoverSeen = shared2.__abhashCiLeftovers;
const cacheReports = shared2.__abhashCiCacheReport;

export type CiServerStorage = {
	at: string;
	caches: CiCacheReport[];
};

/** What the last cache prune found on each server, for the settings page. */
export const ciCacheReports = (): Map<string, CiServerStorage> => cacheReports;

/**
 * Removes CI containers no job owns (a crash mid-launch, a restart, a job
 * GitHub finished without telling us), and networks and work volumes left
 * without any container. A leftover goes only when two sweeps in a row saw
 * it, so a runner being started right now is never taken apart.
 */
const removeOrphans = async () => {
	const jobs = await listCiJobs();
	const { targets, wantsWarm } = await ciFleet(jobs);
	const owned = takenSlots(jobs);
	// Jobs being started hold their slot before any container exists.
	for (const j of jobs) if (j.status === "starting") owned.add(slotOf(j));
	for (const target of targets) {
		try {
			const { stdout } = await runOn(target, listCiContainersScript());
			const slots = parseCiSlots(stdout);
			for (const [id, slot] of slots) {
				// An idle warm runner belongs to the pool, not to a job.
				const pooled =
					slot.warm &&
					!!slot.org &&
					wantsWarm.has(slot.org) &&
					!slot.roles.has("runner") &&
					!slot.roles.has("debug");
				if (!owned.has(id) && !pooled)
					await runOn(target, teardownScript(id)).catch(() => {});
			}
			const { stdout: rest } = await runOn(target, listCiLeftoversScript());
			const leftovers = [...parseCiLeftovers(rest)].filter(
				(id) => !owned.has(id) && !slots.has(id),
			);
			const before = leftoverSeen.get(target) ?? new Set<string>();
			for (const id of leftovers)
				if (before.has(id))
					await runOn(target, teardownScript(id)).catch(() => {});
			leftoverSeen.set(
				target,
				new Set(leftovers.filter((id) => !before.has(id))),
			);
		} catch (error) {
			console.error(`[ci] cleanup on ${target} failed: ${describe(error)}`);
		}
	}
};

/**
 * Prunes per-repository caches on every server CI may use, and pulls the
 * runner and Docker images, so a new `latest` is in place before a job
 * needs it instead of a job pulling it (or updating its runner) first.
 */
export const maintainCiServers = async (): Promise<void> => {
	const jobs = await listCiJobs();
	const { cleanup, helperImage } = await getPlatformDefaults();
	const { targets, macs, settingsByOrg } = await ciFleet(jobs);
	for (const target of macs) {
		if (targets.has(target)) continue;
		await runOn(target, macSweepScript()).catch((error) =>
			console.error(`[ci] maintenance on ${target} failed: ${describe(error)}`),
		);
	}
	const images = new Set<string>();
	for (const s of settingsByOrg.values())
		if (s.enabled) {
			images.add(s.runnerImage);
			images.add(s.dockerImage);
		}
	for (const target of targets) {
		try {
			const { stdout } = await runOn(
				target,
				cachePruneScript({ policy: cleanup, helperImage }),
			);
			cacheReports.set(target, {
				at: new Date().toISOString(),
				caches: parseCacheReport(stdout),
			});
			if (images.size > 0)
				await runOn(target, pullImagesScript([...images])).catch(() => {});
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

/** Reads a finished job's peak memory and stores it for its next run. */
const learnPeak = async (job: CiJob, name: string | null) => {
	if (!job.target) return;
	try {
		const { stdout } = await runOn(job.target, peakScript(slotOf(job)));
		const peak = parsePeak(stdout);
		if (peak !== null)
			await recordPeak(job.organizationId, profileKey(job.repo, name), peak);
	} catch (error) {
		console.error(
			`[ci] reading job ${job.id}'s memory failed: ${describe(error)}`,
		);
	}
};

/**
 * Cleans a finished job's Docker daemon and keeps it for the next job of
 * the same repository; when that is off or fails, null and it goes.
 */
const park = async (
	job: CiJob,
	settings: CiSettings,
): Promise<string | null> => {
	if (!job.target || settings.reuseMinutes <= 0 || !usesDaemon(job, settings))
		return null;
	try {
		const { stdout } = await runOn(job.target, parkScript(slotOf(job)));
		if (!stdout.includes("parked")) return null;
		return new Date(Date.now() + settings.reuseMinutes * 60_000).toISOString();
	} catch (error) {
		console.error(`[ci] parking job ${job.id} failed: ${describe(error)}`);
		return null;
	}
};

const keepForDebug = async (
	job: CiJob,
	settings: CiSettings,
): Promise<string | null> => {
	if (!job.target) return null;
	const size = jobSize(job, settings);
	try {
		await runOn(
			job.target,
			keepForDebugScript({
				slot: slotOf(job),
				repo: job.repo,
				runnerImage: settings.runnerImage,
				cpus: size.cpus,
				memoryGb: size.memoryGb,
				minutes: settings.keepFailedMinutes,
				dockerImage: settings.dockerImage,
			}),
		);
		return new Date(
			Date.now() + settings.keepFailedMinutes * 60_000,
		).toISOString();
	} catch (error) {
		console.error(
			`[ci] keeping job ${job.id} for debugging failed: ${describe(error)}`,
		);
		return null;
	}
};

export type CiDebugState = {
	jobId: string;
	status: CiJobStatus;
	keptUntil: string | null;
	/** Container to open a terminal in, on `serverId` (null for the Dokploy host). */
	container: string | null;
	serverId: string | null;
	serverName: string | null;
	/** Whether Dokploy has a runner for this job: the job asked for one and got it. */
	dokploy: boolean;
};

/** Whether a failed job's workspace is still kept, and where. */
export const ciDebugState = async (
	organizationId: string,
	jobId: string,
): Promise<CiDebugState | null> => {
	const job = await findCiJob(jobId);
	if (!job || job.organizationId !== organizationId) return null;
	const kept = isKept(job) && !!job.target;
	return {
		jobId: job.id,
		status: job.status,
		keptUntil: kept ? (job.keptUntil ?? null) : null,
		container: kept ? ciNames(slotOf(job)).debug : null,
		serverId:
			kept && job.target && job.target !== HOST_TARGET ? job.target : null,
		serverName: job.targetName,
		dokploy: !!job.target,
	};
};

/** Removes a kept job's workspace before its time is up. */
export const releaseKeptJob = async (
	organizationId: string,
	jobId: string,
): Promise<boolean> => {
	const job = await findCiJob(jobId);
	if (!job || job.organizationId !== organizationId || !job.keptUntil)
		return false;
	await teardown(job);
	await patchCiJob(job.id, { keptUntil: null });
	void pumpCiQueue(organizationId);
	return true;
};

/** Stops and removes Dokploy's runner for a job and drops it from the queue. */
export const stopCiRunner = async (
	organizationId: string,
	jobId: string,
): Promise<boolean> => {
	const job = await findCiJob(jobId);
	if (!job || job.organizationId !== organizationId) return false;
	await teardown(job);
	await patchCiJob(job.id, {
		status: "cancelled",
		reason: "Stopped from the CI page",
		keptUntil: null,
		finishedAt: new Date().toISOString(),
	});
	void pumpCiQueue(organizationId);
	return true;
};

/**
 * The tail of a running job's runner output and the step log it hasn't
 * uploaded yet, masked like stored logs. Null once the runner is gone.
 */
export const ciLiveLog = async (
	organizationId: string,
	jobId: string,
): Promise<{ lines: string[]; status: CiJobStatus } | null> => {
	const job = await findCiJob(jobId);
	if (!job || job.organizationId !== organizationId || !job.target) return null;
	if (!isActive(job.status)) return { lines: [], status: job.status };
	const { stdout } = await runOn(job.target, liveLogScript(slotOf(job)));
	const secrets = await repoSecretValues(organizationId, job.repo);
	return { lines: maskLiveLog(stdout, secrets), status: job.status };
};

/** Removes the Actions cache server and its data on every server CI may use. */
export const clearActionsCache = async (
	organizationId: string,
): Promise<{ removed: number; unreachable: number }> => {
	const settings = await getCiSettings(organizationId);
	const results = await Promise.all(
		settings.servers.map((target) =>
			runOn(target, clearActionsCacheScript())
				.then(({ stdout }) => stdout.trim())
				.catch(() => "unreachable"),
		),
	);
	return {
		removed: results.filter((r) => r === "removed").length,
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
			slot: null,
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
	// Imported lazily: the poller imports this module for the webhook path.
	void import("./poller")
		.then(({ startCiPoller }) => startCiPoller())
		.catch((error) => console.error("[ci] poller failed to start", error));
};
