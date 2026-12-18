import { createAppAuth } from "@octokit/auth-app";
import { and, asc, eq, like, ne } from "drizzle-orm";
import { Octokit } from "octokit";
import { db } from "../../../db";
import { abhashCiJob, abhashSettings, github } from "../../../db/schema";
import {
	deriveGithubApiUrl,
	haveGithubRequirements,
} from "../../../utils/providers/github";
import { installationRepos } from "../github/hub";
import { ACTIVE_STATUSES, wantsDokployRunner } from "./decide";
import {
	type CiDeployRule,
	type CiDeployService,
	type DeployRun,
	deployTitle,
	enqueueCiDeploy,
	findCiDeployService,
	getCiDeployRules,
	latestDeploymentTitled,
	organizationsWithCiDeploy,
	pickRunToDeploy,
	serviceUrl,
	setEnvValue,
	updateCiDeployRule,
	writeServiceEnv,
} from "./deploy-on-ci";
import { DISCOVER_EVERY_MS, discoverCandidates } from "./discover";
import { type CiJob, listCiJobs, patchCiJob } from "./jobs";
import { TAKEN_REASON } from "./placement";
import {
	type ApiJob,
	type ApiRun,
	jobPayload,
	pauseUntil,
	pollBackoff,
	reconcileCandidates,
	runHeadRepository,
	runsToCheck,
	selectPollActions,
	shouldListRunJobs,
} from "./poll";
import { handleWorkflowJob } from "./service";
import {
	type CiRepoSettings,
	getCiRepos,
	getCiSettings,
	repoKey,
	updateCiRepo,
} from "./settings";
import { runPassWithWatchdog, StalePassError, type Step } from "./watchdog";

// GitHub REST docs, "Best practices for using the REST API": poll on a fixed
// schedule, send If-None-Match (a 304 doesn't count against the rate limit),
// and stop until retry-after / x-ratelimit-reset when told to.
// Every 4 s: with If-None-Match an unchanged listing costs nothing against
// the rate limit, and a job is seen seconds after GitHub queues it.
const POLL_MS = 4_000;
const ETAG_TTL_MS = 60 * 60_000;
const DEFAULT_BRANCH_TTL_MS = 60 * 60_000;

type Provider = NonNullable<Awaited<ReturnType<typeof providerById>>>;

export type CiPollStatus = {
	/** When the last poll of this organization finished. */
	at: string;
	/** The first problem of that poll, or null when every repository answered. */
	error: string | null;
	repos: number;
};

const shared = globalThis as unknown as {
	__abhashCiPoller?: ReturnType<typeof setTimeout> | true;
	__abhashCiPollStatus?: Map<string, CiPollStatus>;
};
shared.__abhashCiPollStatus ??= new Map();
const statusByOrg = shared.__abhashCiPollStatus;

/** The last poll of an organization's repositories, for the settings page. */
export const ciPollStatus = (organizationId: string): CiPollStatus | null =>
	statusByOrg.get(organizationId) ?? null;

const providerById = (githubId: string) =>
	db.query.github.findFirst({
		where: eq(github.githubId, githubId),
		with: { gitProvider: true },
	});

// One client per connection, so the installation token is reused until it
// expires instead of minted on every request. Throttling and retries are
// off: the poller waits on its own and tries again on the next pass.
const clients = new Map<string, { key: string; client: Octokit }>();
const clientFor = (p: Provider): Octokit => {
	const key = [
		p.githubAppId,
		p.githubInstallationId,
		p.githubUrl,
		p.githubPrivateKey,
	].join("|");
	const hit = clients.get(p.githubId);
	if (hit?.key === key) return hit.client;
	const client = new Octokit({
		authStrategy: createAppAuth,
		auth: {
			appId: p.githubAppId,
			privateKey: p.githubPrivateKey,
			installationId: p.githubInstallationId,
		},
		baseUrl: deriveGithubApiUrl(p.githubUrl),
		throttle: { enabled: false },
		retry: { enabled: false },
	});
	clients.set(p.githubId, { key, client });
	return client;
};

class Paused extends Error {
	constructor(readonly until: number) {
		super(
			`GitHub asked to wait until ${new Date(until).toISOString().slice(11, 19)} UTC`,
		);
	}
}

const etags = new Map<string, { etag: string; data: unknown; at: number }>();

/** A GET with If-None-Match; GitHub's 304 hands back the cached body. */
const get = async <T>(
	githubId: string,
	client: Octokit,
	route: string,
	params: Record<string, string | number>,
): Promise<T> => {
	const key = `${githubId} ${route} ${JSON.stringify(params)}`;
	const hit = etags.get(key);
	const checkPause = (headers: Record<string, string | number | undefined>) => {
		const until = pauseUntil(headers, Date.now());
		if (until !== null) throw new Paused(until);
	};
	try {
		const response = await client.request(route, {
			...params,
			headers: hit ? { "if-none-match": hit.etag } : {},
		});
		const etag = response.headers.etag;
		if (etag) etags.set(key, { etag, data: response.data, at: Date.now() });
		// The answer is good; a pause only delays the next one.
		try {
			checkPause(response.headers);
		} catch (pause) {
			pending.set(githubId, (pause as Paused).until);
		}
		return response.data as T;
	} catch (error) {
		const status = (error as { status?: number }).status;
		const headers =
			(
				error as {
					response?: { headers?: Record<string, string | number | undefined> };
				}
			).response?.headers ?? {};
		if (status === 304 && hit) {
			hit.at = Date.now();
			return hit.data as T;
		}
		if (status === 403 || status === 429) checkPause(headers);
		throw error;
	}
};

/** A pause GitHub asked for in a successful answer, applied after the pass. */
const pending = new Map<string, number>();

const repoState = new Map<
	string,
	{ failures: number; nextAt: number; lastError: string | null }
>();
/** Until when GitHub asked a connection to stop, from its rate limit headers. */
const paused = new Map<string, number>();
const defaultBranches = new Map<string, { at: number; value: string | null }>();
/** Runs where a Dokploy runner was seen working, by runner name. */
const runnerRuns = new Map<string, { repo: string; runId: number }>();
/** When each run's jobs were last listed, and the run's updated_at then. */
const runListed = new Map<string, { at: number; updatedAt: string | null }>();
/** When each unfinished job was last checked against GitHub. */
const lastChecked = new Map<number, number>();

const describe = (error: unknown) => {
	const message = error instanceof Error ? error.message : String(error);
	return message.split("\n")[0]?.slice(0, 200) ?? "GitHub didn't answer";
};

const defaultBranch = async (
	githubId: string,
	client: Octokit,
	owner: string,
	name: string,
): Promise<string | null> => {
	const key = `${githubId} ${owner}/${name}`.toLowerCase();
	const hit = defaultBranches.get(key);
	if (hit && Date.now() - hit.at < DEFAULT_BRANCH_TTL_MS) return hit.value;
	const value = await get<{ default_branch?: string | null }>(
		githubId,
		client,
		"GET /repos/{owner}/{repo}",
		{ owner, repo: name },
	)
		.then((data) => data.default_branch ?? null)
		.catch((error) => {
			if (error instanceof Paused) throw error;
			return hit?.value ?? null;
		});
	defaultBranches.set(key, { at: Date.now(), value });
	return value;
};

/** Asks GitHub about one repository's runs and feeds what changed to the webhook path. */
const pollRepo = async (provider: Provider, repo: string) => {
	const [owner = "", name = ""] = repo.split("/");
	const client = clientFor(provider);
	const githubId = provider.githubId;
	const runs = new Map<number, ApiRun>();
	for (const status of ["queued", "in_progress"]) {
		const data = await get<{ workflow_runs?: ApiRun[] }>(
			githubId,
			client,
			"GET /repos/{owner}/{repo}/actions/runs",
			{ owner, repo: name, status, per_page: 50 },
		);
		for (const run of data.workflow_runs ?? []) runs.set(run.id, run);
	}

	const key = repoKey(repo);
	const all = await listCiJobs();
	const tracked = all
		.filter(
			(j) =>
				repoKey(j.repo) === key &&
				(j.status === "queued" || ACTIVE_STATUSES.includes(j.status)),
		)
		.map((j) => j.runId);
	for (const [runner, seen] of runnerRuns) {
		const job = all.find((j) => j.runnerName === runner);
		if (!job || !ACTIVE_STATUSES.includes(job.status))
			runnerRuns.delete(runner);
		else if (seen.repo === key) tracked.push(seen.runId);
	}
	const runIds = runsToCheck([...runs.keys()], tracked);
	if (runIds.length === 0) return;

	const jobs: ApiJob[] = [];
	for (const runId of runIds) {
		const listedKey = `${githubId} ${runId}`;
		const run = runs.get(runId) ?? null;
		if (
			!shouldListRunJobs({
				run,
				last: runListed.get(listedKey),
				now: Date.now(),
			})
		)
			continue;
		runListed.set(listedKey, {
			at: Date.now(),
			updatedAt: run?.updated_at ?? null,
		});
		const data = await get<{ jobs?: ApiJob[] }>(
			githubId,
			client,
			"GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs",
			{ owner, repo: name, run_id: runId, filter: "latest", per_page: 100 },
		).catch((error) => {
			// A deleted run answers 404; the job record ages out on its own.
			if ((error as { status?: number }).status === 404) return { jobs: [] };
			throw error;
		});
		jobs.push(...(data.jobs ?? []));
	}

	const actions = selectPollActions(jobs, await listCiJobs());
	if (actions.length === 0) return;
	const branch = await defaultBranch(githubId, client, owner, name);
	for (const { job, action } of actions) {
		if (action === "taken") {
			await patchCiJob(String(job.id), (j) =>
				j.status === "queued"
					? {
							status: "skipped",
							reason: TAKEN_REASON,
							finishedAt: new Date().toISOString(),
						}
					: null,
			);
			continue;
		}
		let run = runs.get(job.run_id) ?? null;
		const requeue = action === "requeue";
		if (!run && (action === "queued" || requeue))
			run = await get<ApiRun>(
				githubId,
				client,
				"GET /repos/{owner}/{repo}/actions/runs/{run_id}",
				{ owner, repo: name, run_id: job.run_id },
			).catch(() => null);
		if (action === "in_progress" && job.runner_name)
			runnerRuns.set(job.runner_name, { repo: key, runId: job.run_id });
		await handleWorkflowJob(
			githubId,
			jobPayload(requeue ? "queued" : action, job, run, {
				fullName: repo,
				defaultBranch: branch,
			}),
			{ headRepository: runHeadRepository(run), requeue },
		);
	}
};

/**
 * Checks every job Dokploy still counts as unfinished against GitHub's own
 * record of it, and feeds a finished one to the webhook path, which ends
 * the runner record with GitHub's conclusion, removes its containers and
 * completes the history row. This catches what the run listing can't show:
 * superseded attempts, jobs cancelled by a concurrency group, results of
 * runners that already exited, and webhooks that never arrived.
 */
const reconcileOrganization = async (organizationId: string) => {
	const jobs = await listCiJobs(organizationId);
	const history = await db.query.abhashCiJob.findMany({
		where: and(
			eq(abhashCiJob.organizationId, organizationId),
			ne(abhashCiJob.status, "completed"),
		),
		columns: {
			jobId: true,
			repo: true,
			githubId: true,
			status: true,
			createdAt: true,
		},
		orderBy: asc(abhashCiJob.createdAt),
		limit: 200,
	});
	const now = Date.now();
	const candidates = reconcileCandidates({ jobs, history, lastChecked, now });
	for (const c of candidates) {
		lastChecked.set(c.jobId, now);
		if ((paused.get(c.githubId) ?? 0) > Date.now()) continue;
		const provider = await providerById(c.githubId);
		if (!provider) continue;
		const [owner = "", name = ""] = c.repo.split("/");
		let job: ApiJob | null;
		try {
			job = await get<ApiJob>(
				c.githubId,
				clientFor(provider),
				"GET /repos/{owner}/{repo}/actions/jobs/{job_id}",
				{ owner, repo: name, job_id: c.jobId },
			);
		} catch (error) {
			if (error instanceof Paused) {
				paused.set(c.githubId, error.until);
				return;
			}
			if ((error as { status?: number }).status !== 404) continue;
			job = null;
		}
		const ours = jobs.find((j) => j.id === String(c.jobId));
		const row = history.find((h) => h.jobId === c.jobId);
		if (!job) {
			// The run was deleted: nothing will ever finish this job.
			job = {
				id: c.jobId,
				run_id: ours?.runId ?? 0,
				status: "completed",
				conclusion: "cancelled",
				labels: ours?.labels ?? [],
				runner_name: ours?.runnerName ?? null,
				name: ours?.name ?? null,
				workflow_name: ours?.workflow ?? null,
				completed_at: new Date().toISOString(),
			};
			if (!row && !ours) continue;
		}
		if (job.status === "completed") {
			const branch = await defaultBranch(
				c.githubId,
				clientFor(provider),
				owner,
				name,
			).catch(() => null);
			await handleWorkflowJob(
				c.githubId,
				jobPayload("completed", job, null, {
					fullName: c.repo,
					defaultBranch: branch,
				}),
				{ headRepository: null },
			);
			lastChecked.delete(c.jobId);
		} else if (
			job.status === "in_progress" &&
			job.runner_name &&
			jobs.some(
				(j) => j.runnerName === job?.runner_name && j.id !== String(job?.id),
			)
		) {
			// One of our runners runs it under another job's record: the
			// start event moves the runner over.
			const branch = await defaultBranch(
				c.githubId,
				clientFor(provider),
				owner,
				name,
			).catch(() => null);
			await handleWorkflowJob(
				c.githubId,
				jobPayload("in_progress", job, null, {
					fullName: c.repo,
					defaultBranch: branch,
				}),
				{ headRepository: null },
			);
		} else if (
			job.status === "in_progress" &&
			ours?.status === "queued" &&
			job.runner_name &&
			!jobs.some((j) => j.runnerName === job?.runner_name)
		) {
			await patchCiJob(ours.id, (j) =>
				j.status === "queued"
					? {
							status: "skipped",
							reason: TAKEN_REASON,
							finishedAt: new Date().toISOString(),
						}
					: null,
			);
		}
	}
};

const discoveredAt = new Map<string, number>();

/**
 * Registers repositories that queue jobs for Dokploy runners but were never
 * added under CI, so a new repository's jobs don't wait for an admin. Only
 * repositories pushed in the last day are asked about, and the run listing
 * goes through the ETag cache, so an unchanged answer costs no rate limit.
 */
const discoverRepos = async (
	organizationId: string,
	registered: CiRepoSettings[],
): Promise<void> => {
	if (Date.now() - (discoveredAt.get(organizationId) ?? 0) < DISCOVER_EVERY_MS)
		return;
	discoveredAt.set(organizationId, Date.now());
	const providers = (
		await db.query.github.findMany({ with: { gitProvider: true } })
	).filter(
		(p) =>
			p.gitProvider.organizationId === organizationId &&
			haveGithubRequirements(p),
	);
	const known = registered.map((r) => r.repo);
	for (const provider of providers) {
		const githubId = provider.githubId;
		if ((paused.get(githubId) ?? 0) > Date.now()) continue;
		const repos = await installationRepos(provider).catch(() => []);
		const client = clientFor(provider);
		for (const repo of discoverCandidates(repos, known, Date.now())) {
			try {
				const runs = await get<{ workflow_runs?: ApiRun[] }>(
					githubId,
					client,
					"GET /repos/{owner}/{repo}/actions/runs",
					{
						owner: repo.owner,
						repo: repo.name,
						status: "queued",
						per_page: 10,
					},
				);
				let wanted = false;
				for (const run of runs.workflow_runs ?? []) {
					const data = await get<{ jobs?: ApiJob[] }>(
						githubId,
						client,
						"GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs",
						{
							owner: repo.owner,
							repo: repo.name,
							run_id: run.id,
							filter: "latest",
							per_page: 100,
						},
					);
					wanted = (data.jobs ?? []).some(
						(j) => j.status === "queued" && wantsDokployRunner(j.labels),
					);
					if (wanted) break;
				}
				if (!wanted) continue;
				await updateCiRepo(
					organizationId,
					repo.fullName,
					(current) => ({ ...current, githubId: current.githubId ?? githubId }),
					"ci-discovery",
				);
				known.push(repo.fullName);
				console.log(
					`[ci] added ${repo.fullName}: it queued jobs for Dokploy runners`,
				);
			} catch (error) {
				if (error instanceof Paused) {
					paused.set(githubId, error.until);
					break;
				}
				console.error(
					`[ci] checking ${repo.fullName} for Dokploy jobs failed: ${describe(error)}`,
				);
			}
		}
	}
};

/** The GitHub connection a repository's jobs come through. */
const githubIdFor = (
	row: { repo: string; githubId: string | null },
	jobs: CiJob[],
): string | null =>
	row.githubId ??
	jobs.find((j) => repoKey(j.repo) === repoKey(row.repo))?.githubId ??
	null;

const organizationsWithCi = async (): Promise<string[]> => {
	const rows = await db
		.select({ key: abhashSettings.key })
		.from(abhashSettings)
		.where(like(abhashSettings.key, "ci.settings:%"));
	return rows.map((r) => r.key.slice("ci.settings:".length));
};

const DEPLOY_CHECK_MS = 15_000;
const DEPLOY_WATCH_MS = 60 * 60_000;
/** When each rule last asked GitHub, by organization and service. */
const deployChecked = new Map<string, number>();
/** GitHub connections whose App may not write deployments, until when. */
const noDeployGrant = new Map<string, number>();

/**
 * Posts a GitHub deployment for the commit and follows Dokploy's deploy to
 * its end. Skipped quietly when the App lacks the deployments permission.
 */
const reportGithubDeployment = async (input: {
	provider: Provider;
	owner: string;
	repo: string;
	sha: string;
	title: string;
	service: CiDeployService;
	since: number;
}) => {
	const { provider, owner, repo, sha } = input;
	if ((noDeployGrant.get(provider.githubId) ?? 0) > Date.now()) return;
	const client = clientFor(provider);
	let deploymentId: number;
	try {
		const created = await client.request(
			"POST /repos/{owner}/{repo}/deployments",
			{
				owner,
				repo,
				ref: sha,
				environment: "production",
				auto_merge: false,
				required_contexts: [],
				description: input.title,
				production_environment: true,
			},
		);
		deploymentId = (created.data as { id: number }).id;
	} catch (error) {
		const status = (error as { status?: number }).status;
		if (status === 403 || status === 404)
			noDeployGrant.set(provider.githubId, Date.now() + 60 * 60_000);
		return;
	}
	const url = await serviceUrl(input.service).catch(() => null);
	const post = (state: "in_progress" | "success" | "failure") =>
		client
			.request(
				"POST /repos/{owner}/{repo}/deployments/{deployment_id}/statuses",
				{
					owner,
					repo,
					deployment_id: deploymentId,
					state,
					description: input.title,
					...(url ? { environment_url: url } : {}),
					auto_inactive: state === "success",
				},
			)
			.catch(() => null);
	await post("in_progress");
	const until = Date.now() + DEPLOY_WATCH_MS;
	while (Date.now() < until) {
		await new Promise((resolve) => setTimeout(resolve, 10_000));
		const row = await latestDeploymentTitled(input.service, input.title).catch(
			() => null,
		);
		if (!row || Date.parse(row.createdAt) < input.since - 60_000) continue;
		if (row.status === "done") return void (await post("success"));
		if (row.status === "error" || row.status === "cancelled")
			return void (await post("failure"));
	}
};

/** Deploys one service if its workflow succeeded for a newer commit. */
const checkDeployRule = async (
	organizationId: string,
	rule: CiDeployRule,
	step: Step,
) => {
	const service = await findCiDeployService(rule.serviceType, rule.serviceId);
	const fail = (message: string) =>
		updateCiDeployRule(organizationId, rule.serviceType, rule.serviceId, (r) =>
			r && r.lastError !== message ? { ...r, lastError: message } : r,
		);
	if (!service || service.organizationId !== organizationId)
		return fail("The service is gone");
	if (
		service.sourceType !== "github" ||
		!service.githubId ||
		!service.owner ||
		!service.repository
	)
		return fail("The service isn't built from a GitHub repository");
	if ((paused.get(service.githubId) ?? 0) > Date.now()) return;
	const provider = await providerById(service.githubId);
	if (!provider) return fail("The GitHub connection is gone");
	const data = await get<{ workflow_runs?: DeployRun[] }>(
		provider.githubId,
		clientFor(provider),
		"GET /repos/{owner}/{repo}/actions/runs",
		{
			owner: service.owner,
			repo: service.repository,
			branch: rule.branch,
			status: "success",
			per_page: 30,
		},
	);
	const run = pickRunToDeploy(rule, data.workflow_runs ?? []);
	if (!run?.head_sha) return;
	const sha = run.head_sha;
	const tag = sha.slice(0, rule.shaLength);
	const title = deployTitle(rule.workflow, sha);
	// Claim the run before anything else, so it deploys exactly once even
	// if this pass and the next overlap or Dokploy restarts mid-deploy.
	let claimed = false;
	await updateCiDeployRule(
		organizationId,
		rule.serviceType,
		rule.serviceId,
		(current) => {
			if (!current?.enabled || current.lastRunId === run.id) return current;
			if (
				current.lastRunAt &&
				Date.parse(run.created_at ?? "") <= Date.parse(current.lastRunAt)
			)
				return current;
			claimed = true;
			return {
				...current,
				lastRunId: run.id,
				lastRunAt: run.created_at ?? new Date().toISOString(),
				lastSha: sha,
				lastError: null,
			};
		},
	);
	if (!claimed) return;
	const since = Date.now();
	// A pass given up by the watchdog must not deploy an older run over the
	// one a newer pass has claimed since.
	const stillOurs = async () => {
		step(`deploying ${tag} to ${rule.serviceType} ${rule.serviceId}`);
		const current = (await getCiDeployRules(organizationId)).find(
			(r) =>
				r.serviceType === rule.serviceType && r.serviceId === rule.serviceId,
		);
		return current?.lastRunId === run.id;
	};
	try {
		if (rule.envVar) {
			const fresh = await findCiDeployService(rule.serviceType, rule.serviceId);
			if (!(await stillOurs())) return;
			await writeServiceEnv(
				service,
				setEnvValue(fresh?.env ?? service.env, rule.envVar, tag),
			);
		}
		if (!(await stillOurs())) return;
		const outcome = await enqueueCiDeploy({
			serviceType: rule.serviceType,
			serviceId: rule.serviceId,
			serverId: service.serverId,
			title,
			description: `${run.name ?? rule.workflow} passed on ${rule.branch}${run.html_url ? `: ${run.html_url}` : ""}`,
			source: `CI ${rule.workflow}`,
		});
		await updateCiDeployRule(
			organizationId,
			rule.serviceType,
			rule.serviceId,
			(r) =>
				r
					? {
							...r,
							lastDeployedAt: new Date().toISOString(),
							lastError:
								outcome.status === "queued"
									? null
									: `Deploy ${outcome.status === "held" ? "held by a freeze window" : "waits for approval"}`,
						}
					: r,
		);
		void reportGithubDeployment({
			provider,
			owner: service.owner,
			repo: service.repository,
			sha,
			title,
			service,
			since,
		}).catch(() => {});
	} catch (error) {
		if (error instanceof StalePassError) throw error;
		await fail(`Deploying ${tag} failed: ${describe(error)}`);
	}
};

/** Every "deploy when CI passes" rule, each checked every 15 s. */
const pollCiDeploys = async (step: Step) => {
	for (const organizationId of await organizationsWithCiDeploy()) {
		for (const rule of await getCiDeployRules(organizationId)) {
			if (!rule.enabled) continue;
			const key = `${organizationId} ${rule.serviceType} ${rule.serviceId}`;
			if (Date.now() - (deployChecked.get(key) ?? 0) < DEPLOY_CHECK_MS)
				continue;
			deployChecked.set(key, Date.now());
			step(`checking the deploy rule for ${key}`);
			await checkDeployRule(organizationId, rule, step).catch((error) => {
				if (error instanceof StalePassError) throw error;
				if (error instanceof Paused) return;
				console.error(`[ci] deploy rule for ${key} failed: ${describe(error)}`);
			});
		}
	}
};

/** One pass over every organization that runs CI and asked for polling. */
export const pollCiJobs = async (step: Step = () => {}): Promise<void> => {
	step("reading the job list");
	const jobs = await listCiJobs();
	for (const organizationId of await organizationsWithCi()) {
		step(`reconciling ${organizationId} with GitHub`);
		const settings = await getCiSettings(organizationId);
		if (settings.enabled)
			await reconcileOrganization(organizationId).catch((e) => {
				if (e instanceof StalePassError) throw e;
				console.error(`[ci] reconciling with GitHub failed: ${describe(e)}`);
			});
		if (!settings.enabled || !settings.pollGithub) {
			statusByOrg.delete(organizationId);
			continue;
		}
		step(`looking for new repositories in ${organizationId}`);
		await discoverRepos(organizationId, await getCiRepos(organizationId)).catch(
			(e) => {
				if (e instanceof StalePassError) throw e;
				console.error(
					`[ci] looking for new repositories failed: ${describe(e)}`,
				);
			},
		);
		const repos = await getCiRepos(organizationId);
		let error: string | null = null;
		for (const row of repos) {
			const githubId = githubIdFor(row, jobs);
			if (!githubId) {
				error ??= `${row.repo}: no GitHub connection chosen`;
				continue;
			}
			// Rate limits count per installation; errors count per repository.
			if ((paused.get(githubId) ?? 0) > Date.now()) continue;
			const key = `${githubId} ${repoKey(row.repo)}`;
			const state = repoState.get(key) ?? {
				failures: 0,
				nextAt: 0,
				lastError: null,
			};
			repoState.set(key, state);
			if (state.nextAt > Date.now()) {
				error ??= state.lastError;
				continue;
			}
			// Outside the try: a pass given up by the watchdog is not a GitHub
			// failure and must not put a healthy repository into backoff.
			step(`polling ${row.repo}`);
			try {
				const provider = await providerById(githubId);
				if (!provider) throw new Error("The GitHub connection is gone");
				await pollRepo(provider, row.repo);
				state.failures = 0;
				state.lastError = null;
			} catch (e) {
				if (e instanceof StalePassError) throw e;
				if (e instanceof Paused) {
					paused.set(githubId, e.until);
				} else {
					state.failures++;
					state.nextAt = Date.now() + pollBackoff(state.failures);
				}
				state.lastError = `${row.repo}: ${describe(e)}`;
				error ??= state.lastError;
			}
		}
		for (const [githubId, until] of pending)
			paused.set(githubId, Math.max(paused.get(githubId) ?? 0, until));
		pending.clear();
		statusByOrg.set(organizationId, {
			at: new Date().toISOString(),
			error,
			repos: repos.length,
		});
	}
	step("checking deploy rules");
	await pollCiDeploys(step).catch((error) => {
		if (error instanceof StalePassError) throw error;
		console.error(`[ci] deploy rules failed: ${describe(error)}`);
	});
	const now = Date.now();
	for (const [key, entry] of etags)
		if (now - entry.at > ETAG_TTL_MS) etags.delete(key);
	for (const [key, entry] of runListed)
		if (now - entry.at > ETAG_TTL_MS) runListed.delete(key);
	for (const [id, at] of lastChecked)
		if (now - at > ETAG_TTL_MS) lastChecked.delete(id);
};

/**
 * One step of a poll pass may take this long. GitHub calls give up after five
 * minutes, so anything longer is a call that will never return; the pass is
 * dropped and polling goes on instead of stopping for good.
 */
const POLL_STEP_LIMIT_MS = 6 * 60_000;

/** Polls every few seconds; a pass never overlaps the one before it. */
export const startCiPoller = (): void => {
	if (shared.__abhashCiPoller) return;
	shared.__abhashCiPoller = true;
	const loop = async () => {
		try {
			await runPassWithWatchdog("GitHub poller", POLL_STEP_LIMIT_MS, (step) =>
				pollCiJobs(step),
			);
		} catch (error) {
			console.error("[ci] polling GitHub failed", error);
		}
		const timer = setTimeout(() => void loop(), POLL_MS);
		timer.unref?.();
		shared.__abhashCiPoller = timer;
	};
	void loop();
};
