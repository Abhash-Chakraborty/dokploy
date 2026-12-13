import type { ServerShape } from "./sizes";

export type RunnerIsolation = "docker" | "gvisor" | "kata";

export const ISOLATION_LABELS: Record<RunnerIsolation, string> = {
	docker: "Docker",
	gvisor: "gVisor",
	kata: "Kata Containers",
};

// Names Docker registers these runtimes under in daemon.json; Kata ships
// one per hypervisor.
const RUNTIME_NAMES: Record<Exclude<RunnerIsolation, "docker">, RegExp> = {
	gvisor: /^runsc(-|$)/,
	kata: /^(kata|kata-runtime|io\.containerd\.kata\.v2|kata-(qemu|clh|fc))$/,
};

/** The runtime name Docker lists for an isolation mode, or null when it has none. */
export const findRuntime = (
	isolation: RunnerIsolation,
	runtimes: string[],
): string | null =>
	isolation === "docker"
		? null
		: (runtimes.find((r) => RUNTIME_NAMES[isolation].test(r)) ?? null);

export type RuntimeChoice = {
	/** --runtime for the runner and its Docker daemon; null for Docker's default. */
	runtime: string | null;
	/** Whether jobs get their own Docker daemon. */
	dind: boolean;
	/** Why the job didn't get what was asked, or what it can't do, for the job's row. */
	note: string | null;
};

/** The runtime a job uses on a server, falling back to Docker with a reason. */
export const pickRuntime = (
	isolation: RunnerIsolation,
	shape: Pick<ServerShape, "runtimes"> | null,
	serverName: string,
): RuntimeChoice => {
	if (isolation === "docker") return { runtime: null, dind: true, note: null };
	const runtime = findRuntime(isolation, shape?.runtimes ?? []);
	const label = ISOLATION_LABELS[isolation];
	if (!runtime)
		return {
			runtime: null,
			dind: true,
			note: shape?.runtimes
				? `${label} isn't installed on ${serverName}, so this job runs with plain Docker`
				: `Couldn't see the runtimes on ${serverName}, so this job runs with plain Docker`,
		};
	// gVisor can't run a privileged Docker daemon, so jobs there get none.
	if (isolation === "gvisor")
		return {
			runtime,
			dind: false,
			note: "Runs under gVisor: docker commands aren't available in this job",
		};
	return { runtime, dind: true, note: null };
};
