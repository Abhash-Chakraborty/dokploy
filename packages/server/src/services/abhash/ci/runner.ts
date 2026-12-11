import { createHash } from "node:crypto";
import { buildCachePrune, type CleanupPolicy } from "../cleanup/smart-prune";
import { quoteForShell } from "../ssh/elevate";

export const CI_LABEL = "com.abhash.ci";
export const CI_JOB_LABEL = "com.abhash.ci.job";
export const CI_CACHE_LABEL = "com.abhash.ci.cache";
const RUNNER_UID = 1001;
const WORK_DIR = "/home/runner/_work";
const LAST_USED = ".dokploy-last-used";

const assertJobId = (jobId: string) => {
	if (!/^\d{1,20}$/.test(jobId)) throw new Error(`Bad CI job id: ${jobId}`);
};

export const ciNames = (
	jobId: string,
): { runner: string; docker: string; network: string; work: string } => {
	assertJobId(jobId);
	const base = `dokploy-ci-${jobId}`;
	return {
		runner: base,
		docker: `${base}-docker`,
		network: base,
		work: `${base}-work`,
	};
};

/** One cache volume per repository; the hash keeps "a/b-c" and "a-b/c" apart. */
export const cacheVolumeName = (repo: string): string => {
	const lower = repo.toLowerCase();
	const slug = lower.replace(/[^a-z0-9_.-]+/g, "-").slice(0, 60);
	const hash = createHash("sha256").update(lower).digest("hex").slice(0, 8);
	return `dokploy-ci-cache-${slug}-${hash}`;
};

export type RunnerSpec = {
	jobId: string;
	repo: string;
	jitConfig: string;
	cpus: number;
	memoryGb: number;
	runnerImage: string;
	dockerImage: string;
	/** Named volume for the Docker-in-Docker data root, or null to start cold. */
	cacheVolume: string | null;
	policy: CleanupPolicy;
};

const limits = (spec: Pick<RunnerSpec, "cpus" | "memoryGb">) => {
	const memory = `${Math.max(256, Math.round(spec.memoryGb * 1024))}m`;
	// Equal swap and memory limits mean no swap, so a runaway build is killed
	// instead of thrashing the host.
	return `--cpus ${Number(spec.cpus.toFixed(2))} --memory ${memory} --memory-swap ${memory} --pids-limit 4096`;
};

const labels = (spec: Pick<RunnerSpec, "jobId" | "repo">, role: string) =>
	[
		`--label ${CI_LABEL}=1`,
		`--label ${CI_JOB_LABEL}=${spec.jobId}`,
		`--label ${quoteForShell(`${CI_LABEL}.repo=${spec.repo}`)}`,
		`--label ${CI_LABEL}.role=${role}`,
	].join(" ");

/**
 * Starts a one-shot runner next to its own Docker daemon. The runner reaches
 * that daemon over a network only the two share, so `docker build` works in
 * a workflow without ever seeing the host's socket. The work directory is a
 * volume both mount at the same path, so bind mounts from a job resolve.
 */
export const launchRunnerScript = (spec: RunnerSpec): string => {
	const n = ciNames(spec.jobId);
	const cap = limits(spec);
	const jit = quoteForShell(`ACTIONS_RUNNER_JITCONFIG=${spec.jitConfig}`);
	const trim = [
		`touch /var/lib/docker/${LAST_USED}`,
		buildCachePrune(spec.policy).trim(),
		`docker image prune --all --force --filter until=${Math.max(1, Math.floor(spec.policy.buildCacheAgeHours))}h >/dev/null 2>&1 || true`,
	].join("\n");
	const runnerCommand = `c="$ACTIONS_RUNNER_JITCONFIG"; unset ACTIONS_RUNNER_JITCONFIG; exec ./run.sh --jitconfig "$c"`;
	return [
		"set -e",
		`docker network create ${labels(spec, "network")} ${n.network} >/dev/null`,
		`docker volume create --label ${CI_LABEL}=1 --label ${CI_JOB_LABEL}=${spec.jobId} ${n.work} >/dev/null`,
		spec.cacheVolume
			? `docker volume create --label ${CI_CACHE_LABEL}=1 --label ${quoteForShell(`${CI_LABEL}.repo=${spec.repo}`)} ${spec.cacheVolume} >/dev/null`
			: "",
		[
			`docker run -d --rm --name ${n.docker}`,
			`--network ${n.network} --network-alias docker`,
			"--privileged",
			labels(spec, "docker"),
			cap,
			"-e DOCKER_TLS_CERTDIR=",
			`-v ${n.work}:${WORK_DIR}`,
			spec.cacheVolume ? `-v ${spec.cacheVolume}:/var/lib/docker` : "",
			quoteForShell(spec.dockerImage),
			">/dev/null",
		]
			.filter(Boolean)
			.join(" "),
		`i=0; until docker exec ${n.docker} docker info >/dev/null 2>&1; do i=$((i+1)); if [ "$i" -ge 60 ]; then echo "Docker-in-Docker did not start" >&2; exit 1; fi; sleep 1; done`,
		`docker exec ${n.docker} chown ${RUNNER_UID}:${RUNNER_UID} ${WORK_DIR}`,
		spec.cacheVolume
			? `docker exec ${n.docker} sh -c ${quoteForShell(trim)} >/dev/null 2>&1 || true`
			: "",
		'envf=$(mktemp); trap \'rm -f "$envf"\' EXIT; chmod 600 "$envf"',
		`printf '%s\\n' ${jit} > "$envf"`,
		[
			`docker run -d --rm --name ${n.runner}`,
			`--network ${n.network}`,
			labels(spec, "runner"),
			cap,
			'--env-file "$envf"',
			"-e DOCKER_HOST=tcp://docker:2375",
			`-v ${n.work}:${WORK_DIR}`,
			quoteForShell(spec.runnerImage),
			`bash -c ${quoteForShell(runnerCommand)}`,
			">/dev/null",
		].join(" "),
	]
		.filter(Boolean)
		.join("\n");
};

/** Removes a job's runner, its Docker daemon, work volume and network. */
export const teardownScript = (jobId: string): string => {
	const n = ciNames(jobId);
	return [
		`docker rm -f -v ${n.runner} ${n.docker} >/dev/null 2>&1 || true`,
		`for i in 1 2 3 4 5; do docker volume rm ${n.work} >/dev/null 2>&1 && break; docker volume inspect ${n.work} >/dev/null 2>&1 || break; sleep 2; done`,
		`docker network rm ${n.network} >/dev/null 2>&1 || true`,
	].join("\n");
};

/** "<job id> <role>" for each CI container on a server. */
export const listCiContainersScript = (): string =>
	`docker ps -a --filter label=${CI_LABEL}=1 --format '{{.Label "${CI_JOB_LABEL}"}} {{.Label "${CI_LABEL}.role"}}'`;

export const parseCiContainers = (stdout: string): Map<string, Set<string>> => {
	const out = new Map<string, Set<string>>();
	for (const line of stdout.split("\n")) {
		const [job, role] = line.trim().split(/\s+/);
		if (!job || !/^\d+$/.test(job)) continue;
		const roles = out.get(job) ?? new Set<string>();
		if (role) roles.add(role);
		out.set(job, roles);
	}
	return out;
};

/**
 * Drops per-repository caches nobody used within the age limit, and caches
 * that grew past twice the build cache cap (the cap again for images). A
 * cache a running job holds is never touched. Inside a cache, each job
 * already trims build cache and old images when it starts.
 */
export const cachePruneScript = (input: {
	policy: CleanupPolicy;
	helperImage: string;
}): string => {
	const ageSeconds =
		Math.max(1, Math.floor(input.policy.buildCacheAgeHours)) * 3600;
	const maxKb =
		Math.max(1, Math.floor(input.policy.buildCacheGb)) * 2 * 1024 * 1024;
	const probe = `stat -c %Y /c/${LAST_USED} 2>/dev/null || echo 0; du -sk /c 2>/dev/null | cut -f1`;
	return `
now=$(date +%s); removed=0
for v in $(docker volume ls -q --filter label=${CI_CACHE_LABEL}=1); do
  [ -n "$(docker ps -aq --filter volume="$v")" ] && continue
  set -- $(docker run --rm -v "$v":/c:ro --entrypoint sh ${quoteForShell(input.helperImage)} -c ${quoteForShell(probe)} 2>/dev/null | tr '\\n' ' ')
  used=\${1:-0}; kb=\${2:-0}
  if [ $((now - used)) -gt ${ageSeconds} ] || [ "$kb" -gt ${maxKb} ]; then
    docker volume rm "$v" >/dev/null 2>&1 && removed=$((removed + 1))
  fi
done
echo "Removed $removed CI caches"
`;
};

/** Removes one repository's cache unless a job is using it. */
export const clearCacheScript = (volume: string): string => {
	const v = quoteForShell(volume);
	return `if ! docker volume inspect ${v} >/dev/null 2>&1; then echo missing; elif [ -n "$(docker ps -aq --filter volume=${v})" ]; then echo busy; else docker volume rm ${v} >/dev/null && echo removed; fi`;
};
