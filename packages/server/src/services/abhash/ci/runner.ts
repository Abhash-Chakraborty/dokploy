import { createHash } from "node:crypto";
import { buildCachePrune, type CleanupPolicy } from "../cleanup/smart-prune";
import { quoteForShell } from "../ssh/elevate";
import { LIVE_LOG_MARK } from "./log-store";
import { macTeardownScript } from "./mac-runner";

export const CI_LABEL = "com.abhash.ci";
export const CI_JOB_LABEL = "com.abhash.ci.job";
export const CI_CACHE_LABEL = "com.abhash.ci.cache";
export const CI_WARM_LABEL = "com.abhash.ci.warm";
const CI_ORG_LABEL = "com.abhash.ci.org";
const CI_PART_LABEL = "com.abhash.ci.cache-part";
const CI_SERVICE_LABEL = "com.abhash.ci.service";
const RUNNER_UID = 1001;
const WORK_DIR = "/home/runner/_work";
const TOOL_DIR = `${WORK_DIR}/_tool`;
const HOME_CACHE = "/home/runner/.cache";
const LAST_USED = ".dokploy-last-used";
/** Where the runner leaves its container's peak memory when it exits. */
const PEAK_FILE = `${WORK_DIR}/.dokploy-mem-peak`;
/** Where a container's memory sampler keeps the highest value it saw. */
const MEM_MAX_FILE = "/tmp/dokploy-mem-max";
const MEM_PID_FILE = "/tmp/dokploy-mem.pid";

/**
 * Memory a container really needs: anonymous memory, shared memory and the
 * kernel's own. Not memory.peak: that counts page cache too, which the
 * kernel hands back under pressure. An e2e job "peaked" at 17 GB that way
 * while it needed 2.7 GB, and the queue planned it at its full size (22.12).
 */
const MEM_NOW =
	"awk '/^(anon|shmem|kernel) /{t+=$2} END{printf \"%.0f\", t}' /sys/fs/cgroup/memory.stat 2>/dev/null";

/**
 * A loop that samples MEM_NOW every two seconds and keeps the highest
 * value. A new sampler stops the previous one and starts from zero, so a
 * reused daemon measures each job on its own.
 */
export const memSamplerScript = (): string =>
	[
		`kill $(cat ${MEM_PID_FILE} 2>/dev/null) 2>/dev/null`,
		`echo $$ > ${MEM_PID_FILE}`,
		`m=0; echo 0 > ${MEM_MAX_FILE}`,
		`while :; do s=$(${MEM_NOW}); if [ "\${s:-0}" -gt "$m" ]; then m=$s; echo $m > ${MEM_MAX_FILE}; fi; sleep 2; done`,
	].join("; ");

/**
 * falcondev-oss/github-actions-cache-server (MIT), which speaks the v2 cache
 * service protocol actions/cache and the setup-* actions use. Pinned to the
 * multi-arch index of v10.0.3.
 */
export const ACTIONS_CACHE_IMAGE =
	"ghcr.io/falcondev-oss/github-actions-cache-server:10.0.3@sha256:b1707aa64c9c1e4b69b49222eab9088f2fadfb51c57153787efb6b533c734cbb";
export const ACTIONS_CACHE_CONTAINER = "dokploy-ci-actions-cache";
const ACTIONS_CACHE_VOLUME = "dokploy-ci-actions-cache-data";
const ACTIONS_CACHE_ALIAS = "actions-cache";
export const ACTIONS_CACHE_URL = `http://${ACTIONS_CACHE_ALIAS}:3000/`;

/**
 * A pull-through cache of Docker Hub for the jobs' Docker daemons, so a
 * daemon that starts without the repository's cache (a second job of the
 * same repository, a warm runner) still pulls service images over the
 * local network. Docker only sends Docker Hub pulls to a mirror, and falls
 * back to Docker Hub when the mirror doesn't answer.
 */
export const REGISTRY_MIRROR_IMAGE = "registry:2.8.3";
export const REGISTRY_MIRROR_CONTAINER = "dokploy-ci-registry-mirror";
const REGISTRY_MIRROR_VOLUME = "dokploy-ci-registry-mirror-data";
const REGISTRY_MIRROR_ALIAS = "registry-mirror";
export const REGISTRY_MIRROR_URL = `http://${REGISTRY_MIRROR_ALIAS}:5000`;

/**
 * Arguments for a job's Docker daemon. An explicit --tls=false skips the
 * 15 s pause dockerd adds when it listens on TCP without TLS; the daemon is
 * only reachable on the job's own network.
 */
export const DIND_ARGS = `--tls=false --registry-mirror=${REGISTRY_MIRROR_URL}`;

const assertSlot = (id: string) => {
	if (!/^w?\d{1,20}$/.test(id)) throw new Error(`Bad CI job id: ${id}`);
};

export const ciNames = (
	id: string,
): {
	runner: string;
	docker: string;
	network: string;
	work: string;
	debug: string;
} => {
	assertSlot(id);
	const base = `dokploy-ci-${id}`;
	return {
		runner: base,
		docker: `${base}-docker`,
		network: base,
		work: `${base}-work`,
		debug: `${base}-debug`,
	};
};

/** A warm runner's id; the "w" keeps it apart from GitHub's numeric job ids. */
export const warmSlotId = (now = Date.now(), salt = Math.random()): string =>
	`w${now}${Math.floor(salt * 1000)
		.toString()
		.padStart(3, "0")}`;

/** Per-repository volumes the runner itself keeps between jobs. */
export const stickyVolumes = (
	cacheVolume: string,
): { tools: string; home: string } => ({
	tools: `${cacheVolume}-tools`,
	home: `${cacheVolume}-home`,
});

/**
 * Tool caches one repository can have at once. setup-python, setup-node and
 * friends unpack into the tool cache without a lock, so two jobs writing the
 * same one corrupt it. Each job takes the first copy no running container
 * holds; past the pool a job unpacks into its own workspace.
 */
export const TOOL_CACHE_POOL = 8;

export const toolCacheVolumes = (cacheVolume: string): string[] => {
	const first = stickyVolumes(cacheVolume).tools;
	return [
		first,
		...Array.from(
			{ length: TOOL_CACHE_POOL - 1 },
			(_, i) => `${first}-${i + 2}`,
		),
	];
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
	/**
	 * The repository's cache, or null to start cold. A cold launch mounts it
	 * as the Docker data root; both kinds mount its sticky volumes.
	 */
	cacheVolume: string | null;
	/**
	 * Base name of the package and tool cache volumes; defaults to the
	 * cache volume. Null leaves them out.
	 */
	stickyVolume?: string | null;
	policy: CleanupPolicy;
	/** A warm runner's id whose network and Docker daemon the job takes. */
	warmSlot?: string | null;
	/**
	 * A finished job's slot of the same repository, parked with its Docker
	 * daemon, network and caches still up: only the runner starts, and the
	 * daemon is resized to this job's limits.
	 */
	reuseSlot?: string | null;
	/**
	 * Where a cold launch puts its runner when the job's own id is taken: a
	 * runner started for this job may run another job there (GitHub hands a
	 * runner any queued job with matching labels).
	 */
	slot?: string | null;
	/** Point the runner at the Actions cache server; null leaves GitHub's cache. */
	actionsCache?: { maxGb: number } | null;
	/** A container runtime such as runsc for the runner and its Docker daemon. */
	runtime?: string | null;
	/** Start the job's own Docker daemon; off under gVisor, which can't run it. */
	dind?: boolean;
	/** Pass /dev/kvm to the runner, for the Android emulator. */
	kvm?: boolean;
};

/**
 * A job reserves `memoryGb` when Dokploy counts what fits on a server, but its
 * container may use this much more before it is killed. Jobs average well
 * under their reservation, so one job peaking (turbo running lint, typecheck,
 * tests and the build at once) doesn't fail while the others stay small.
 */
export const CI_MEMORY_HEADROOM_GB = 1;

const memoryLimit = (spec: Pick<RunnerSpec, "memoryGb">) =>
	`${Math.max(256, Math.round((spec.memoryGb + CI_MEMORY_HEADROOM_GB) * 1024))}m`;

const limits = (spec: Pick<RunnerSpec, "cpus" | "memoryGb">) => {
	const memory = memoryLimit(spec);
	// Equal swap and memory limits mean no swap, so a runaway build is killed
	// instead of thrashing the host.
	return `--cpus ${Number(spec.cpus.toFixed(2))} --memory ${memory} --memory-swap ${memory} --pids-limit 4096`;
};

const labels = (spec: { id: string; repo?: string | null }, role: string) =>
	[
		`--label ${CI_LABEL}=1`,
		`--label ${CI_JOB_LABEL}=${spec.id}`,
		spec.repo
			? `--label ${quoteForShell(`${CI_LABEL}.repo=${spec.repo}`)}`
			: "",
		`--label ${CI_LABEL}.role=${role}`,
	]
		.filter(Boolean)
		.join(" ");

const utf16 = (text: string) =>
	[...text]
		.map(
			(c) =>
				`\\x${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}\\x00`,
		)
		.join("");

// The stock runner overwrites ACTIONS_RESULTS_URL with GitHub's on every job.
// Renaming the variable it writes (the cache server's documented patch) keeps
// ours. Only applied when the URL is set, so a runner without it is untouched.
const RESULTS_URL_PATCH = `s/${utf16("ACTIONS_RESULTS_URL")}/${utf16("ACTIONS_RESULTS_ORL")}/g`;

const STICKY_ENV = [
	`RUNNER_TOOL_CACHE=${TOOL_DIR}`,
	`AGENT_TOOLSDIRECTORY=${TOOL_DIR}`,
	`npm_config_cache=${HOME_CACHE}/npm`,
	`npm_config_store_dir=${HOME_CACHE}/pnpm-store`,
	`YARN_CACHE_FOLDER=${HOME_CACHE}/yarn`,
	`GOMODCACHE=${HOME_CACHE}/go-mod`,
	`BUN_INSTALL_CACHE_DIR=${HOME_CACHE}/bun`,
	`PIP_CACHE_DIR=${HOME_CACHE}/pip`,
	`UV_CACHE_DIR=${HOME_CACHE}/uv`,
];

/**
 * Disconnects every container still on a job network (the shared Actions cache
 * and registry mirror join each one), then removes it. Naming the shared
 * containers one by one missed the mirror, so `network rm` failed silently and
 * networks piled up on the host (274 on saits-build, 2026-12-16).
 */
const removeNetwork = (network: string) =>
	[
		`for c in $(docker network inspect -f '{{range .Containers}}{{.Name}} {{end}}' ${network} 2>/dev/null); do docker network disconnect -f ${network} "$c" >/dev/null 2>&1 || true; done`,
		`docker network rm ${network} >/dev/null 2>&1 || true`,
	].join("\n");

/**
 * A job that is started again (its first start failed halfway) finds that
 * attempt's network and daemon. Clear them first, so the retry doesn't fail on
 * "network with name ... already exists" forever. A runner that is up is
 * left alone: then the job really is running.
 */
const clearFailedStart = (n: ReturnType<typeof ciNames>) =>
	[
		`if [ -z "$(docker ps -q --filter name=^${n.runner}$)" ]; then`,
		`docker rm -f -v ${n.runner} ${n.docker} ${n.debug} >/dev/null 2>&1 || true`,
		removeNetwork(n.network),
		"fi",
	].join("\n");

const createNetwork = (n: ReturnType<typeof ciNames>, flags: string) =>
	`docker network create ${flags} ${n.network} >/dev/null`;

const waitForDocker = (n: ReturnType<typeof ciNames>) =>
	`i=0; until docker exec ${n.docker} docker info >/dev/null 2>&1; do i=$((i+1)); if [ "$i" -ge 60 ]; then echo "Docker-in-Docker did not start" >&2; exit 1; fi; sleep 1; done`;

const actionsCacheConfig = (maxGb: number) =>
	createHash("sha256")
		.update(`${ACTIONS_CACHE_IMAGE}|${maxGb}`)
		.digest("hex")
		.slice(0, 12);

/**
 * Starts the Actions cache server unless it already runs with this config.
 * It publishes no port: each job's network is connected to it on its own,
 * so it never sees the host network and jobs never see each other.
 */
export const ensureActionsCacheScript = (maxGb: number): string => {
	const want = actionsCacheConfig(maxGb);
	const bytes = Math.floor(maxGb * 1024 ** 3);
	const run = [
		`docker run -d --name ${ACTIONS_CACHE_CONTAINER} --restart unless-stopped`,
		`--label ${CI_SERVICE_LABEL}=actions-cache --label ${CI_LABEL}.config=${want}`,
		"--cpus 1 --memory 512m",
		`-e API_BASE_URL=${ACTIONS_CACHE_URL.replace(/\/$/, "")}`,
		`-e CACHE_MAX_SIZE_BYTES=${bytes}`,
		"-e CACHE_CLEANUP_OLDER_THAN_DAYS=30",
		`-v ${ACTIONS_CACHE_VOLUME}:/app/.data`,
		quoteForShell(ACTIONS_CACHE_IMAGE),
		">/dev/null",
	].join(" ");
	return [
		`have=$(docker inspect -f '{{index .Config.Labels "${CI_LABEL}.config"}} {{.State.Running}}' ${ACTIONS_CACHE_CONTAINER} 2>/dev/null || true)`,
		`if [ "$have" != "${want} true" ]; then`,
		`  docker rm -f ${ACTIONS_CACHE_CONTAINER} >/dev/null 2>&1 || true`,
		`  docker volume create --label ${CI_SERVICE_LABEL}=actions-cache ${ACTIONS_CACHE_VOLUME} >/dev/null`,
		`  ${run}`,
		"fi",
	].join("\n");
};

/** Starts the Docker Hub mirror unless it already runs with this image. */
export const ensureRegistryMirrorScript = (): string => {
	const want = createHash("sha256")
		.update(REGISTRY_MIRROR_IMAGE)
		.digest("hex")
		.slice(0, 12);
	const run = [
		`docker run -d --name ${REGISTRY_MIRROR_CONTAINER} --restart unless-stopped`,
		`--label ${CI_SERVICE_LABEL}=registry-mirror --label ${CI_LABEL}.config=${want}`,
		"--cpus 1 --memory 512m",
		"-e REGISTRY_PROXY_REMOTEURL=https://registry-1.docker.io",
		"-e REGISTRY_LOG_LEVEL=warn",
		`-v ${REGISTRY_MIRROR_VOLUME}:/var/lib/registry`,
		quoteForShell(REGISTRY_MIRROR_IMAGE),
		">/dev/null",
	].join(" ");
	return [
		`have=$(docker inspect -f '{{index .Config.Labels "${CI_LABEL}.config"}} {{.State.Running}}' ${REGISTRY_MIRROR_CONTAINER} 2>/dev/null || true)`,
		`if [ "$have" != "${want} true" ]; then`,
		`  docker rm -f ${REGISTRY_MIRROR_CONTAINER} >/dev/null 2>&1 || true`,
		`  docker volume create --label ${CI_SERVICE_LABEL}=registry-mirror ${REGISTRY_MIRROR_VOLUME} >/dev/null`,
		`  ${run}`,
		"fi",
	].join("\n");
};

/** Starts the mirror if needed and joins it to a job's network; never fails a launch. */
const connectRegistryMirror = (network: string) =>
	[
		`( ${ensureRegistryMirrorScript().replaceAll("\n", "\n  ")}\n) >/dev/null 2>&1 || true`,
		`docker network connect --alias ${REGISTRY_MIRROR_ALIAS} ${network} ${REGISTRY_MIRROR_CONTAINER} >/dev/null 2>&1 || true`,
	].join("\n");

/** Connects the cache server to a job's network; sets $cache_ok on success. */
const connectActionsCache = (network: string) =>
	[
		"cache_ok=",
		`if docker network connect --alias ${ACTIONS_CACHE_ALIAS} ${network} ${ACTIONS_CACHE_CONTAINER} >/dev/null 2>&1 || docker inspect -f '{{json .NetworkSettings.Networks}}' ${ACTIONS_CACHE_CONTAINER} 2>/dev/null | grep -q '"${network}"'; then cache_ok=1; fi`,
	].join("\n");

/**
 * Starts a warm runner: the network, work volume and Docker daemon a job
 * needs, so a job only waits for its runner process. It holds no repository
 * cache, since it doesn't know which repository comes next; the Docker Hub
 * mirror keeps its image pulls local.
 */
export const warmSlotScript = (spec: {
	slot: string;
	organizationId: string;
	cpus: number;
	memoryGb: number;
	dockerImage: string;
}): string => {
	const n = ciNames(spec.slot);
	const warm = `--label ${CI_WARM_LABEL}=1 --label ${quoteForShell(`${CI_ORG_LABEL}=${spec.organizationId}`)}`;
	const id = { id: spec.slot };
	return [
		"set -e",
		createNetwork(n, `${labels(id, "network")} ${warm}`),
		`docker volume create --label ${CI_LABEL}=1 --label ${CI_JOB_LABEL}=${spec.slot} ${n.work} >/dev/null`,
		connectRegistryMirror(n.network),
		[
			`docker run -d --rm --name ${n.docker}`,
			`--network ${n.network} --network-alias docker`,
			"--privileged",
			labels(id, "docker"),
			warm,
			limits(spec),
			"-e DOCKER_TLS_CERTDIR=",
			`-v ${n.work}:${WORK_DIR}`,
			quoteForShell(spec.dockerImage),
			DIND_ARGS,
			">/dev/null",
		].join(" "),
		waitForDocker(n),
		`docker exec ${n.docker} chown ${RUNNER_UID}:${RUNNER_UID} ${WORK_DIR}`,
	].join("\n");
};

/**
 * Trims a repository cache inside its daemon: build cache by age and size,
 * and dangling images. Tagged images stay; `image prune --all --filter
 * until=` goes by when an image was built, not when it was last used, so it
 * dropped service images like postgres on every job. The whole volume goes
 * when it outgrows its cap (cachePruneScript).
 */
export const cacheTrimScript = (policy: CleanupPolicy): string =>
	[
		`touch /var/lib/docker/${LAST_USED}`,
		buildCachePrune(policy).trim(),
		"docker image prune --force >/dev/null 2>&1 || true",
	].join("\n");

/**
 * Starts a one-shot runner next to its own Docker daemon. The runner reaches
 * that daemon over a network only the two share, so `docker build` works in
 * a workflow without ever seeing the host's socket. The work directory is a
 * volume both mount at the same path, so bind mounts from a job resolve.
 * With a warm slot, the daemon and network already run and only the runner
 * starts.
 */
export const launchRunnerScript = (spec: RunnerSpec): string => {
	const dind = spec.dind ?? true;
	const reuse = dind ? (spec.reuseSlot ?? null) : null;
	const slot =
		reuse ?? (dind ? spec.warmSlot : null) ?? spec.slot ?? spec.jobId;
	assertSlot(spec.jobId);
	assertSlot(slot);
	const n = ciNames(slot);
	const cap = limits(spec);
	const runtime = spec.runtime
		? `--runtime=${quoteForShell(spec.runtime)}`
		: "";
	const id = { id: slot, repo: spec.repo };
	const jit = quoteForShell(`ACTIONS_RUNNER_JITCONFIG=${spec.jitConfig}`);
	const patch = `[ -n "$ACTIONS_RESULTS_URL" ] && { sed -i ${quoteForShell(RESULTS_URL_PATCH)} bin/Runner.Worker.dll 2>/dev/null || true; }`;
	// The image leaves /home/runner group-writable; GitHub's runners don't, and
	// scripts that check their home's permissions (ssh, restic, tony-backup) refuse it.
	const homeMode = "sudo -n chmod go-w /home/runner 2>/dev/null || true; ";
	// The runner isn't exec'd: once it exits, the shell writes the container's
	// peak memory into the workspace, where Dokploy reads it to plan the next
	// run of this job. Signals still reach the runner.
	const runnerCommand = `${homeMode}${spec.actionsCache ? `${patch}; ` : ""}c="$ACTIONS_RUNNER_JITCONFIG"; unset ACTIONS_RUNNER_JITCONFIG; ( ${memSamplerScript()} ) >/dev/null 2>&1 & ./run.sh --jitconfig "$c" & p=$!; trap 'kill -TERM $p 2>/dev/null' TERM INT; wait $p; rc=$?; while kill -0 $p 2>/dev/null; do wait $p; rc=$?; done; cat ${MEM_MAX_FILE} > ${PEAK_FILE} 2>/dev/null; exit $rc`;
	// Package and tool caches take concurrent jobs, so they don't depend on
	// whether this job got the repository's Docker cache.
	const stickyBase =
		spec.stickyVolume === undefined ? spec.cacheVolume : spec.stickyVolume;
	const sticky = stickyBase ? stickyVolumes(stickyBase) : null;
	const repoLabel = `--label ${quoteForShell(`${CI_LABEL}.repo=${spec.repo}`)}`;
	const cacheVolume = dind ? spec.cacheVolume : null;
	const daemon = [
		connectRegistryMirror(n.network),
		cacheVolume
			? [
					`docker volume create --label ${CI_CACHE_LABEL}=1 ${repoLabel} ${cacheVolume} >/dev/null`,
					// One data root takes one daemon. Anything still holding it (a
					// kept job, a leftover) makes this job start without it
					// instead of hanging on the boltdb lock.
					`data_root=; [ -z "$(docker ps -q --filter volume=${cacheVolume})" ] && data_root="-v ${cacheVolume}:/var/lib/docker"`,
				].join("\n")
			: "",
		[
			`docker run -d --rm --name ${n.docker}`,
			`--network ${n.network} --network-alias docker`,
			"--privileged",
			runtime,
			labels(id, "docker"),
			cap,
			"-e DOCKER_TLS_CERTDIR=",
			`-v ${n.work}:${WORK_DIR}`,
			sticky ? "$sticky_mounts" : "",
			cacheVolume ? "$data_root" : "",
			quoteForShell(spec.dockerImage),
			DIND_ARGS,
			">/dev/null",
		]
			.filter(Boolean)
			.join(" "),
		waitForDocker(n),
		`docker exec ${n.docker} chown ${RUNNER_UID}:${RUNNER_UID} ${WORK_DIR}`,
	];
	// Without a daemon nothing else sets the work volume's owner.
	const noDaemon = [
		`docker run --rm --user 0 --entrypoint chown -v ${n.work}:${WORK_DIR} ${quoteForShell(spec.runnerImage)} ${RUNNER_UID}:${RUNNER_UID} ${WORK_DIR} >/dev/null`,
	];
	const cold =
		(spec.warmSlot || reuse) && dind
			? []
			: [
					clearFailedStart(n),
					createNetwork(n, labels(id, "network")),
					`docker volume create --label ${CI_LABEL}=1 --label ${CI_JOB_LABEL}=${slot} ${n.work} >/dev/null`,
					...(dind ? daemon : noDaemon),
				];
	// The home cache (npm, pnpm, pip, ...) is safe to share; the tool cache
	// is not, so each job takes a free copy from the pool.
	const pickSticky = sticky
		? [
				`docker volume create --label ${CI_PART_LABEL}=home ${repoLabel} ${sticky.home} >/dev/null`,
				`tools=; for t in ${toolCacheVolumes(stickyBase as string).join(" ")}; do [ -z "$(docker ps -q --filter volume=$t)" ] && { tools=$t; break; }; done`,
				`[ -n "$tools" ] && docker volume create --label ${CI_PART_LABEL}=tools ${repoLabel} "$tools" >/dev/null`,
				`docker run --rm --user 0 --entrypoint chown -v ${sticky.home}:/h ${quoteForShell(spec.runnerImage)} ${RUNNER_UID}:${RUNNER_UID} /h >/dev/null`,
				`[ -n "$tools" ] && docker run --rm --user 0 --entrypoint chown -v "$tools":/t ${quoteForShell(spec.runnerImage)} ${RUNNER_UID}:${RUNNER_UID} /t >/dev/null`,
				`sticky_mounts="-v ${sticky.home}:${HOME_CACHE}"; [ -n "$tools" ] && sticky_mounts="$sticky_mounts -v $tools:${TOOL_DIR}"`,
			].join("\n")
		: "";
	// A parked daemon already has a tool cache mounted; the runner takes the
	// same one, so paths a job bind-mounts from it resolve in the daemon.
	const reuseSteps = reuse
		? [
				`docker exec ${n.docker} docker info >/dev/null 2>&1 || { echo "The parked Docker daemon is gone" >&2; exit 1; }`,
				`docker update --cpus ${Number(spec.cpus.toFixed(2))} --memory ${memoryLimit(spec)} --memory-swap ${memoryLimit(spec)} ${n.docker} >/dev/null 2>&1 || true`,
				sticky
					? [
							`tools=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "${TOOL_DIR}"}}{{.Name}}{{end}}{{end}}' ${n.docker})`,
							`sticky_mounts="-v ${sticky.home}:${HOME_CACHE}"; [ -n "$tools" ] && sticky_mounts="$sticky_mounts -v $tools:${TOOL_DIR}"`,
						].join("\n")
					: "",
				`docker rm -f ${n.runner} >/dev/null 2>&1 || true`,
			]
		: [];
	return [
		"set -e",
		...reuseSteps,
		...(cold.length > 0 ? [pickSticky, ...cold] : cold),
		spec.actionsCache
			? `( ${ensureActionsCacheScript(spec.actionsCache.maxGb).replaceAll("\n", "\n  ")}\n) >/dev/null 2>&1 || true`
			: "",
		spec.actionsCache ? connectActionsCache(n.network) : "",
		cold.length > 0 || reuse ? "" : pickSticky,
		'envf=$(mktemp); trap \'rm -f "$envf"\' EXIT; chmod 600 "$envf"',
		`printf '%s\\n' ${jit} > "$envf"`,
		spec.actionsCache
			? `cache_env=; [ -n "$cache_ok" ] && cache_env="-e ACTIONS_RESULTS_URL=${ACTIONS_CACHE_URL} -e ACTIONS_CACHE_URL=${ACTIONS_CACHE_URL}"`
			: "",
		// Measures this job's use of its Docker daemon, from zero.
		dind
			? `docker exec -d ${n.docker} sh -c ${quoteForShell(memSamplerScript())} >/dev/null 2>&1 || true`
			: "",
		[
			`docker run -d --rm --name ${n.runner}`,
			// In the daemon's network namespace, as on GitHub's runners and the old
			// self-hosted ones: ports that job containers publish answer on localhost
			// (compose stacks, `services:` with ports, health checks on *.localhost).
			dind ? `--network container:${n.docker}` : `--network ${n.network}`,
			runtime,
			labels(id, "runner"),
			`--label ${CI_LABEL}.for=${spec.jobId}`,
			cap,
			spec.kvm ? '--device /dev/kvm --group-add "$(stat -c %g /dev/kvm)"' : "",
			'--env-file "$envf"',
			dind ? "-e DOCKER_HOST=tcp://docker:2375" : "",
			spec.actionsCache ? "$cache_env" : "",
			`-v ${n.work}:${WORK_DIR}`,
			sticky
				? ["$sticky_mounts", ...STICKY_ENV.map((e) => `-e ${e}`)].join(" ")
				: "",
			quoteForShell(spec.runnerImage),
			`bash -c ${quoteForShell(runnerCommand)}`,
			">/dev/null",
		]
			.filter(Boolean)
			.join(" "),
		// The trim runs after the runner started, so the job doesn't wait on it.
		cacheVolume
			? `[ -n "$data_root" ] && docker exec -d ${n.docker} sh -c ${quoteForShell(cacheTrimScript(spec.policy))} >/dev/null 2>&1 || true`
			: "",
	]
		.filter(Boolean)
		.join("\n");
};

/**
 * Keeps a failed job's workspace: a shell container from the runner image on
 * the job's network, with its work volume and Docker daemon, so the failure
 * can be looked at. It exits on its own after the retention time.
 */
export const keepForDebugScript = (spec: {
	slot: string;
	repo: string;
	runnerImage: string;
	cpus: number;
	memoryGb: number;
	minutes: number;
	/** Restarts the job's daemon from this image without the shared cache. */
	dockerImage?: string;
}): string => {
	const n = ciNames(spec.slot);
	return [
		`docker rm -f ${n.debug} >/dev/null 2>&1 || true`,
		spec.dockerImage
			? releaseCacheScript(spec.slot, {
					dockerImage: spec.dockerImage,
					cpus: spec.cpus,
					memoryGb: spec.memoryGb,
				})
			: "",
		[
			`docker run -d --rm --name ${n.debug}`,
			`--network ${n.network}`,
			labels({ id: spec.slot, repo: spec.repo }, "debug"),
			limits(spec),
			"-e DOCKER_HOST=tcp://docker:2375",
			`-v ${n.work}:${WORK_DIR}`,
			`-w ${WORK_DIR}`,
			"--entrypoint sleep",
			quoteForShell(spec.runnerImage),
			String(Math.max(60, Math.round(spec.minutes * 60) + 120)),
			">/dev/null",
		].join(" "),
	]
		.filter(Boolean)
		.join("\n");
};

/**
 * A kept job must not hold the repository's Docker cache: a daemon locks its
 * data root, and the next job's daemon would hang on "waiting for response
 * from boltdb open". When the job's daemon has the cache mounted, it stops
 * cleanly and a fresh daemon without the cache takes its place, so the kept
 * shell still has Docker and the workspace, and the cache is free at once.
 */
export const releaseCacheScript = (
	slot: string,
	spec: { dockerImage: string; cpus: number; memoryGb: number },
): string => {
	const n = ciNames(slot);
	return [
		`if docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/docker"}}{{.Type}}{{end}}{{end}}' ${n.docker} 2>/dev/null | grep -q volume; then`,
		`  docker stop -t 20 ${n.docker} >/dev/null 2>&1 || true`,
		`  i=0; while docker inspect ${n.docker} >/dev/null 2>&1; do i=$((i+1)); [ "$i" -ge 30 ] && { docker rm -f ${n.docker} >/dev/null 2>&1 || true; }; [ "$i" -ge 40 ] && break; sleep 0.5; done`,
		[
			`  docker run -d --rm --name ${n.docker}`,
			`--network ${n.network} --network-alias docker`,
			"--privileged",
			labels({ id: slot }, "docker"),
			limits(spec),
			"-e DOCKER_TLS_CERTDIR=",
			`-v ${n.work}:${WORK_DIR}`,
			quoteForShell(spec.dockerImage),
			DIND_ARGS,
			">/dev/null 2>&1 || true",
		].join(" "),
		"fi",
	].join("\n");
};

/**
 * Job ids of CI networks and work volumes on a server, one per line, so
 * leftovers without any container can be found.
 */
export const listCiLeftoversScript = (): string =>
	[
		`docker network ls --filter label=${CI_LABEL}=1 --format '{{.Label "${CI_JOB_LABEL}"}}' 2>/dev/null || true`,
		`docker volume ls --filter label=${CI_JOB_LABEL} --format '{{.Label "${CI_JOB_LABEL}"}}' 2>/dev/null || true`,
	].join("\n");

export const parseCiLeftovers = (stdout: string): Set<string> =>
	new Set(
		stdout
			.split("\n")
			.map((l) => l.trim())
			.filter((l) => /^w?\d{1,20}$/.test(l)),
	);

/** The runner's own output and the step log pages it hasn't uploaded yet. */
export const liveLogScript = (slot: string): string => {
	const n = ciNames(slot);
	const pages =
		"ls -1tr /home/runner/_diag/pages/*.log 2>/dev/null | tail -n 3 | xargs -r cat";
	return [
		`docker logs --tail 200 ${n.runner} 2>&1 || true`,
		`echo ${quoteForShell(LIVE_LOG_MARK)}`,
		`docker exec ${n.runner} sh -c ${quoteForShell(pages)} 2>/dev/null | tail -n 1500 || true`,
	].join("\n");
};

/**
 * Prints a finished job's peak memory in bytes: the runner's, then its
 * Docker daemon's (which holds every container the job started). The runner
 * is read live while it still runs, else from the file it left on exit.
 */
export const peakScript = (slot: string): string => {
	const n = ciNames(slot);
	return [
		"r=; i=0",
		`while [ -z "$r" ] && [ "$i" -lt 3 ]; do r=$(docker exec ${n.runner} cat ${MEM_MAX_FILE} 2>/dev/null || docker exec ${n.docker} cat ${PEAK_FILE} 2>/dev/null || true); [ -z "$r" ] && sleep 1; i=$((i+1)); done`,
		`d=$(docker exec ${n.docker} cat ${MEM_MAX_FILE} 2>/dev/null || true)`,
		'echo "${r:-0} ${d:-0}"',
	].join("\n");
};

/**
 * Readies a finished job's slot for the next job of the same repository:
 * the runner goes, the containers and networks the job started inside its
 * daemon go, and the workspace is emptied, while the daemon keeps its
 * images, build cache and named volumes as the repository cache does.
 * Prints "parked" when the daemon is still healthy.
 */
export const parkScript = (slot: string): string => {
	const n = ciNames(slot);
	const inside = [
		'ids=$(docker ps -aq); [ -n "$ids" ] && docker rm -f -v $ids >/dev/null 2>&1',
		"docker network prune -f >/dev/null 2>&1",
		"docker volume prune -f >/dev/null 2>&1",
		`find ${WORK_DIR} -mindepth 1 -maxdepth 1 ! -name _tool -exec rm -rf {} + 2>/dev/null`,
		"true",
	].join("; ");
	return [
		`docker rm -f -v ${n.runner} ${n.debug} >/dev/null 2>&1 || true`,
		`docker exec ${n.docker} sh -c ${quoteForShell(inside)} >/dev/null 2>&1 || true`,
		`docker exec ${n.docker} docker info >/dev/null 2>&1 && echo parked || true`,
	].join("\n");
};

/** Removes a job's runner, its Docker daemon, work volume and network. */
export const teardownScript = (id: string): string => {
	const n = ciNames(id);
	return [
		`docker rm -f -v ${n.runner} ${n.docker} ${n.debug} >/dev/null 2>&1 || true`,
		`for i in 1 2 3 4 5; do docker volume rm ${n.work} >/dev/null 2>&1 && break; docker volume inspect ${n.work} >/dev/null 2>&1 || break; sleep 2; done`,
		removeNetwork(n.network),
		/^\d+$/.test(id) ? macTeardownScript(id) : "",
	]
		.filter(Boolean)
		.join("\n");
};

/** "<job id> <role> <warm> <organization>" for each CI container on a server. */
export const listCiContainersScript = (): string =>
	`docker ps -a --filter label=${CI_LABEL}=1 --format '{{.Label "${CI_JOB_LABEL}"}} {{.Label "${CI_LABEL}.role"}} {{.Label "${CI_WARM_LABEL}"}} {{.Label "${CI_ORG_LABEL}"}}'`;

export type CiSlot = { roles: Set<string>; warm: boolean; org: string | null };

export const parseCiSlots = (stdout: string): Map<string, CiSlot> => {
	const out = new Map<string, CiSlot>();
	for (const line of stdout.split("\n")) {
		const [id, role, warm, org] = line.trim().split(/\s+/);
		if (!id || !/^w?\d+$/.test(id)) continue;
		const slot = out.get(id) ?? { roles: new Set(), warm: false, org: null };
		if (role) slot.roles.add(role);
		if (warm === "1") slot.warm = true;
		if (org) slot.org = org;
		out.set(id, slot);
	}
	return out;
};

/**
 * Warm runners of an organization that no job has taken: only their Docker
 * daemon runs, and no job record names them.
 */
export const idleWarmSlots = (
	slots: Map<string, CiSlot>,
	organizationId: string,
	taken: Set<string>,
): string[] =>
	[...slots.entries()]
		.filter(
			([id, s]) =>
				s.warm &&
				s.org === organizationId &&
				!taken.has(id) &&
				s.roles.has("docker") &&
				!s.roles.has("runner") &&
				!s.roles.has("debug"),
		)
		.map(([id]) => id)
		.sort();

export const parseCiContainers = (stdout: string): Map<string, Set<string>> =>
	new Map([...parseCiSlots(stdout)].map(([id, slot]) => [id, slot.roles]));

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
  [ -n "$(docker ps -aq --filter volume="$v")" ] && { echo "cache $v busy"; continue; }
  set -- $(docker run --rm -v "$v":/c:ro --entrypoint sh ${quoteForShell(input.helperImage)} -c ${quoteForShell(probe)} 2>/dev/null | tr '\\n' ' ')
  used=\${1:-0}; kb=\${2:-0}
  parts="$v-home $v-tools"; i=2; while [ $i -le ${TOOL_CACHE_POOL} ]; do parts="$parts $v-tools-$i"; i=$((i + 1)); done
  held=; for p in $parts; do [ -n "$(docker ps -aq --filter volume="$p")" ] && held=1; done
  if [ -n "$held" ]; then echo "cache $v $kb busy"; continue; fi
  sticky=0
  for p in $parts; do
    docker volume inspect "$p" >/dev/null 2>&1 || continue
    k=$(docker run --rm -v "$p":/c:ro --entrypoint du ${quoteForShell(input.helperImage)} -sk /c 2>/dev/null | cut -f1)
    sticky=$((sticky + \${k:-0}))
  done
  if [ $((now - used)) -gt ${ageSeconds} ] || [ "$kb" -gt ${maxKb} ]; then
    docker volume rm "$v" >/dev/null 2>&1 && removed=$((removed + 1))
    docker volume rm $parts >/dev/null 2>&1 || true
    echo "cache $v $((kb + sticky)) removed"
  elif [ "$sticky" -gt ${maxKb} ]; then
    docker volume rm $parts >/dev/null 2>&1 || true
    echo "cache $v $kb trimmed"
  else
    echo "cache $v $((kb + sticky)) kept"
  fi
done
echo "Removed $removed CI caches"
`;
};

/** Removes one repository's cache and sticky volumes unless a job uses them. */
export const clearCacheScript = (volume: string): string => {
	const sticky = stickyVolumes(volume);
	const all = [volume, sticky.home, ...toolCacheVolumes(volume)].map(
		quoteForShell,
	);
	return [
		`found=; busy=; for v in ${all.join(" ")}; do docker volume inspect "$v" >/dev/null 2>&1 || continue; found=1; [ -n "$(docker ps -aq --filter volume="$v")" ] && busy=1; done`,
		`if [ -z "$found" ]; then echo missing; elif [ -n "$busy" ]; then echo busy; else for v in ${all.join(" ")}; do docker volume rm "$v" >/dev/null 2>&1 || true; done; echo removed; fi`,
	].join("\n");
};

/** Removes the Actions cache server and everything it stored. */
export const clearActionsCacheScript = (): string =>
	[
		`if docker volume inspect ${ACTIONS_CACHE_VOLUME} >/dev/null 2>&1 || docker inspect ${ACTIONS_CACHE_CONTAINER} >/dev/null 2>&1; then`,
		`  docker rm -f ${ACTIONS_CACHE_CONTAINER} >/dev/null 2>&1 || true`,
		`  docker volume rm ${ACTIONS_CACHE_VOLUME} >/dev/null 2>&1 || true`,
		"  echo removed",
		"else echo missing; fi",
	].join("\n");

/** Bytes the Actions cache holds on a server, or nothing when it isn't there. */
export const actionsCacheUsageScript = (helperImage: string): string =>
	`docker volume inspect ${ACTIONS_CACHE_VOLUME} >/dev/null 2>&1 && docker run --rm -v ${ACTIONS_CACHE_VOLUME}:/c:ro --entrypoint du ${quoteForShell(helperImage)} -sk /c 2>/dev/null | cut -f1 || true`;

export type CiCacheReport = {
	volume: string;
	/** Data root plus package and tool caches; null while a job uses it. */
	kb: number | null;
	state: "kept" | "removed" | "trimmed" | "busy";
};

/** The lines cachePruneScript prints about each repository cache. */
export const parseCacheReport = (stdout: string): CiCacheReport[] =>
	stdout.split("\n").flatMap((line) => {
		const m = line
			.trim()
			.match(/^cache (\S+) (?:(\d+) )?(kept|removed|trimmed|busy)$/);
		if (!m?.[1] || !m[3]) return [];
		return [
			{
				volume: m[1],
				kb: m[2] ? Number(m[2]) : null,
				state: m[3] as CiCacheReport["state"],
			},
		];
	});

/** Pulls images ahead of jobs; a failed pull leaves the old image in place. */
export const pullImagesScript = (images: string[]): string =>
	images
		.map((i) => `docker pull -q ${quoteForShell(i)} >/dev/null 2>&1 || true`)
		.join("\n");
