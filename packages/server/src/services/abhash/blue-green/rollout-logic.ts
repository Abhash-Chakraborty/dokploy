import type { CreateServiceOptions } from "dockerode";
import type {
	CanaryLowTraffic,
	CanarySide,
	DeployStrategy,
	RolloutPoint,
} from "../../../db/schema/abhash-blue-green";
import type {
	FileConfig,
	HttpService,
} from "../../../utils/traefik/file-types";
import { BLUE_GREEN_LABEL, NEXT_SUFFIX, nextServiceName } from "./logic";

export const STRATEGIES: DeployStrategy[] = ["rolling", "blue_green", "canary"];
export const DEFAULT_CANARY_STEPS = [5, 25, 50, 100];
/** Swarm counts the grace period in nanoseconds. */
export const DEFAULT_STOP_GRACE_NS = 30_000_000_000;
/** Below this gap a slower p95 is noise, whatever the ratio says. */
export const MIN_LATENCY_GAP_MS = 20;

/** Docker's own default is 10 s; apps get 30 s unless they set their own. */
export const stopGracePeriodFor = (value: number | null | undefined) =>
	value ?? DEFAULT_STOP_GRACE_NS;

/** Whole percents from 1 to 100, ascending, always ending at 100. */
export const normalizeCanarySteps = (steps: number[]) => {
	const clean = [
		...new Set(
			steps.map((n) => Math.round(n)).filter((n) => n >= 1 && n <= 100),
		),
	].sort((a, b) => a - b);
	if (clean.at(-1) !== 100) clean.push(100);
	return clean;
};

export type CanaryNext =
	| { kind: "weight"; step: number; weight: number }
	| { kind: "finish" };

/** What follows step `current`: the next weight, or the finish once 100 is due. */
export const nextCanaryStep = (
	steps: number[],
	current: number,
): CanaryNext => {
	const normalized = normalizeCanarySteps(steps);
	const step = current + 1;
	const weight = normalized[step];
	if (weight === undefined || weight >= 100) return { kind: "finish" };
	return { kind: "weight", step, weight };
};

export const firstCanaryStep = (steps: number[]): CanaryNext =>
	nextCanaryStep(steps, -1);

const escapeRegex = (value: string) =>
	value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const servicePrefix = (appName: string) => `${appName}-service-`;
const canaryPrefix = (appName: string) => `${appName}-canary-`;
export const canaryLiveName = (appName: string, key: string) =>
	`${canaryPrefix(appName)}live-${key}`;
export const canaryNextName = (appName: string, key: string) =>
	`${canaryPrefix(appName)}next-${key}`;
export const stickyCookieName = (appName: string) =>
	`${appName.replace(/[^A-Za-z0-9_-]/g, "_")}_canary`;

const loadBalancerOf = (service: HttpService | undefined) =>
	service && "loadBalancer" in service ? service.loadBalancer : undefined;
const isWeighted = (service: HttpService | undefined) =>
	!!service && "weighted" in service && !!service.weighted;

/**
 * Splits every domain service of the app between the live and next copies.
 * The first call moves each original service, untouched, to a `-canary-live-`
 * child and adds a `-canary-next-` twin with only the host changed; later
 * calls only change the weights. Routers keep pointing at the same name.
 */
export const withCanaryWeights = (
	config: FileConfig,
	appName: string,
	weight: number,
	options: { sticky?: boolean } = {},
): FileConfig => {
	const current = config.http?.services;
	if (!current) return config;
	const services: Record<string, HttpService> = { ...current };
	const host = new RegExp(
		`^(https?://)${escapeRegex(appName)}(?:${escapeRegex(NEXT_SUFFIX)})?(?=:|/|$)`,
	);
	const nextWeight = Math.min(100, Math.max(0, Math.round(weight)));
	for (const [name, service] of Object.entries(current)) {
		if (!name.startsWith(servicePrefix(appName))) continue;
		const key = name.slice(servicePrefix(appName).length);
		const liveName = canaryLiveName(appName, key);
		const nextName = canaryNextName(appName, key);
		const loadBalancer = loadBalancerOf(service);
		if (loadBalancer) {
			services[liveName] = service;
			services[nextName] = {
				loadBalancer: {
					...loadBalancer,
					servers: loadBalancer.servers.map((server) => ({
						...server,
						url: server.url.replace(host, `$1${nextServiceName(appName)}`),
					})) as typeof loadBalancer.servers,
				},
			};
		} else if (!isWeighted(service) || !services[liveName]) {
			continue;
		}
		services[name] = {
			weighted: {
				services: [
					{ name: liveName, weight: 100 - nextWeight },
					{ name: nextName, weight: nextWeight },
				],
				...(options.sticky && {
					sticky: {
						cookie: { name: stickyCookieName(appName), httpOnly: true },
					},
				}),
			},
		};
	}
	return { ...config, http: { ...config.http, services } };
};

/**
 * Undoes `withCanaryWeights` in one change: each domain service gets back the
 * child for `target`. For "live" that is the original service, byte for byte.
 */
export const withoutCanary = (
	config: FileConfig,
	appName: string,
	target: "live" | "next" = "live",
): FileConfig => {
	const current = config.http?.services;
	if (!current) return config;
	const services: Record<string, HttpService> = {};
	for (const [name, service] of Object.entries(current)) {
		if (name.startsWith(canaryPrefix(appName))) continue;
		if (name.startsWith(servicePrefix(appName)) && isWeighted(service)) {
			const key = name.slice(servicePrefix(appName).length);
			const child =
				current[
					target === "live"
						? canaryLiveName(appName, key)
						: canaryNextName(appName, key)
				];
			services[name] = child ?? service;
			continue;
		}
		services[name] = service;
	}
	return { ...config, http: { ...config.http, services } };
};

/** The weight on the next copy, read back from the app's Traefik file. */
export const canaryWeightFromConfig = (
	config: FileConfig | null | undefined,
	appName: string,
): number | null => {
	for (const [name, service] of Object.entries(config?.http?.services ?? {})) {
		if (!name.startsWith(servicePrefix(appName)) || !isWeighted(service)) {
			continue;
		}
		const weighted = (service as { weighted: { services?: unknown[] } })
			.weighted;
		const next = (weighted.services as { name?: string; weight?: number }[])
			?.filter((s) => s.name?.startsWith(`${canaryPrefix(appName)}next-`))
			.at(0);
		if (next) return next.weight ?? 0;
	}
	return null;
};

export type AccessEntry = {
	ServiceName?: string;
	ServiceAddr?: string;
	ServiceURL?: { Host?: string } | null;
	DownstreamStatus?: number;
	OriginStatus?: number;
	Duration?: number;
	StartUTC?: string;
	time?: string;
};

/** Which copy served a request, from the Traefik service or backend address. */
export const sideOf = (
	entry: AccessEntry,
	appName: string,
): "live" | "next" | null => {
	const name = entry.ServiceName ?? "";
	if (name.startsWith(`${canaryPrefix(appName)}next-`)) return "next";
	if (name.startsWith(`${canaryPrefix(appName)}live-`)) return "live";
	const address = entry.ServiceAddr || entry.ServiceURL?.Host || "";
	const host = address.split(":")[0];
	if (host === nextServiceName(appName)) return "next";
	if (host === appName) return "live";
	return null;
};

const emptySide = (): CanarySide => ({
	requests: 0,
	errors: 0,
	errorRate: 0,
	p95Ms: null,
});

export const percentile = (values: number[], p: number) => {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const index = Math.min(
		sorted.length - 1,
		Math.max(0, Math.ceil(p * sorted.length) - 1),
	);
	return sorted[index] ?? null;
};

/** Requests, 5xx and p95 per copy between `from` and `to`, from Traefik's JSON access log. */
export const summarizeAccessLog = (
	log: string,
	appName: string,
	window: { from: Date; to: Date },
): { live: CanarySide; next: CanarySide } => {
	const sides = { live: emptySide(), next: emptySide() };
	const durations: Record<"live" | "next", number[]> = { live: [], next: [] };
	const from = window.from.getTime();
	const to = window.to.getTime();
	for (const raw of log.split("\n")) {
		const line = raw.trim();
		if (!line.startsWith("{") || !line.endsWith("}")) continue;
		let entry: AccessEntry;
		try {
			entry = JSON.parse(line) as AccessEntry;
		} catch {
			continue;
		}
		const time = Date.parse(entry.StartUTC ?? entry.time ?? "");
		if (Number.isNaN(time) || time < from || time > to) continue;
		const side = sideOf(entry, appName);
		if (!side) continue;
		sides[side].requests += 1;
		const status = entry.DownstreamStatus ?? entry.OriginStatus ?? 0;
		if (status >= 500) sides[side].errors += 1;
		if (typeof entry.Duration === "number") {
			durations[side].push(entry.Duration / 1_000_000);
		}
	}
	for (const side of ["live", "next"] as const) {
		const s = sides[side];
		s.errorRate = s.requests > 0 ? s.errors / s.requests : 0;
		const p95 = percentile(durations[side], 0.95);
		s.p95Ms = p95 === null ? null : Math.round(p95);
	}
	return sides;
};

export type CanaryThresholds = {
	maxErrorPercent: number;
	errorRatio: number;
	latencyRatio: number;
	minRequests: number;
	lowTraffic: CanaryLowTraffic;
};

export type CanaryVerdict = {
	verdict: NonNullable<RolloutPoint["verdict"]>;
	reason: string;
};

const pct = (rate: number) => `${(rate * 100).toFixed(1)}%`;

/**
 * Decides one step. The new copy fails on a 5xx rate above max(limit, ratio ×
 * live) or a p95 above ratio × live. The live copy's numbers only count once
 * it served the minimum too, so a quiet live copy can't loosen or tighten the
 * check by accident.
 */
export const judgeCanary = (
	stats: { live: CanarySide; next: CanarySide },
	t: CanaryThresholds,
): CanaryVerdict => {
	const { live, next } = stats;
	if (next.requests < t.minRequests) {
		const counted = `${next.requests} request${next.requests === 1 ? "" : "s"} to the new copy, ${t.minRequests} needed`;
		return t.lowTraffic === "hold"
			? {
					verdict: "hold",
					reason: `Not enough traffic (${counted}). Holding this step.`,
				}
			: {
					verdict: "low",
					reason: `Not enough traffic (${counted}). Continuing.`,
				};
	}
	const liveCounts = live.requests >= t.minRequests;
	const errorLimit = Math.max(
		t.maxErrorPercent / 100,
		liveCounts ? t.errorRatio * live.errorRate : 0,
	);
	if (next.errorRate > errorLimit) {
		return {
			verdict: "fail",
			reason: `The new copy answered ${pct(next.errorRate)} with 5xx (${next.errors} of ${next.requests}); the limit was ${pct(errorLimit)}${liveCounts ? `, live had ${pct(live.errorRate)}` : ""}.`,
		};
	}
	if (
		liveCounts &&
		live.p95Ms !== null &&
		next.p95Ms !== null &&
		next.p95Ms > t.latencyRatio * live.p95Ms &&
		next.p95Ms - live.p95Ms >= MIN_LATENCY_GAP_MS
	) {
		return {
			verdict: "fail",
			reason: `The new copy's p95 was ${next.p95Ms} ms against ${live.p95Ms} ms on live, over the ${t.latencyRatio}× limit.`,
		};
	}
	const latency =
		liveCounts && live.p95Ms !== null
			? `p95 ${next.p95Ms ?? "-"} ms vs ${live.p95Ms} ms`
			: "latency not compared, live had too little traffic";
	return {
		verdict: "pass",
		reason: `5xx ${pct(next.errorRate)} vs ${liveCounts ? pct(live.errorRate) : "-"} on live, ${latency}.`,
	};
};

type ContainerTemplate = Extract<
	NonNullable<CreateServiceOptions["TaskTemplate"]>,
	{ ContainerSpec?: unknown }
>;

export const releaseServiceName = (appName: string) => `${appName}-release`;

/**
 * A run-once Swarm job from the deploy's own spec: same image, env, networks,
 * mounts and placement, with the release command in place of the entrypoint.
 * No ports, no health check, no Traefik labels, no restarts.
 */
export const releaseJobSpec = (
	settings: CreateServiceOptions,
	appName: string,
	command: string,
): CreateServiceOptions => {
	const template = settings.TaskTemplate as ContainerTemplate | undefined;
	const { HealthCheck: _health, ...containerSpec } =
		template?.ContainerSpec ?? {};
	const labels = Object.fromEntries(
		Object.entries(containerSpec.Labels ?? {}).filter(
			([key]) => !key.startsWith("traefik."),
		),
	);
	return {
		Name: releaseServiceName(appName),
		Labels: { [BLUE_GREEN_LABEL]: "release" },
		TaskTemplate: {
			...template,
			ContainerSpec: {
				...containerSpec,
				Command: ["sh", "-c", command],
				Args: [],
				Labels: { ...labels, [BLUE_GREEN_LABEL]: "release" },
			},
			RestartPolicy: { Condition: "none", MaxAttempts: 0 },
		},
		Mode: {
			ReplicatedJob: { MaxConcurrent: 1, TotalCompletions: 1 },
		} as CreateServiceOptions["Mode"],
	};
};

export type ReleaseTaskSample = {
	state: string | null;
	exitCode: number | null;
	error: string | null;
};

export type ReleaseVerdict =
	| { kind: "running" }
	| { kind: "ok" }
	| { kind: "failed"; reason: string };

/** Reads the job's task: done with 0 passes, anything else that ended fails. */
export const releaseVerdict = (
	task: ReleaseTaskSample | null,
	elapsedMs: number,
	timeoutMs: number,
): ReleaseVerdict => {
	if (task?.state === "complete" && (task.exitCode ?? 0) === 0) {
		return { kind: "ok" };
	}
	if (
		task &&
		["failed", "rejected", "shutdown", "orphaned", "complete"].includes(
			task.state ?? "",
		)
	) {
		return {
			kind: "failed",
			reason:
				task.exitCode !== null && task.exitCode !== 0
					? `The release command exited with code ${task.exitCode}${task.error ? `: ${task.error}` : ""}`
					: `The release command did not run: ${task.error ?? task.state}`,
		};
	}
	if (elapsedMs >= timeoutMs) {
		return {
			kind: "failed",
			reason: `The release command was still running after ${Math.round(timeoutMs / 1000)} s`,
		};
	}
	return { kind: "running" };
};

/** Docker's multiplexed log stream: an 8-byte header before each frame. */
export const demuxDockerLogs = (buffer: Buffer) => {
	const out: string[] = [];
	let offset = 0;
	while (offset + 8 <= buffer.length) {
		const kind = buffer[offset];
		const size = buffer.readUInt32BE(offset + 4);
		if (kind === undefined || kind > 2 || offset + 8 + size > buffer.length) {
			return buffer.toString("utf8");
		}
		out.push(buffer.toString("utf8", offset + 8, offset + 8 + size));
		offset += 8 + size;
	}
	return out.join("");
};
