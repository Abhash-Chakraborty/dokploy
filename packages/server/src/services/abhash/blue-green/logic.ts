import type { CreateServiceOptions } from "dockerode";
import type {
	BlueGreenPhase,
	BlueGreenTarget,
} from "../../../db/schema/abhash-blue-green";
import type {
	FileConfig,
	HttpLoadBalancerService,
	HttpRouter,
	HttpService,
} from "../../../utils/traefik/file-types";

export const NEXT_SUFFIX = "-next";
export const nextServiceName = (appName: string) => `${appName}${NEXT_SUFFIX}`;
export const previewRouterName = (appName: string) =>
	`${appName}-bluegreen-preview`;
export const BLUE_GREEN_LABEL = "com.abhash.blue-green";

export type BlueGreenAction =
	| "start"
	| "check"
	| "healthy"
	| "unhealthy"
	| "switch"
	| "switchBack"
	| "finish"
	| "finished"
	| "finishFailed"
	| "cancel"
	| "abort"
	| "fail";

/** Phases where a run is under way and Dokploy owns a `-next` service. */
export const ACTIVE_PHASES: BlueGreenPhase[] = [
	"starting",
	"checking",
	"waiting",
	"canary",
	"switched",
	"finishing",
];

/** Traffic is on `-next`: a new deploy would overwrite the image both copies use. */
export const BLOCKING_PHASES: BlueGreenPhase[] = [
	"canary",
	"switched",
	"finishing",
];

const ALLOWED: Record<BlueGreenAction, BlueGreenPhase[]> = {
	start: [
		"idle",
		"finished",
		"switched_back",
		"cancelled",
		"failed",
		"waiting",
	],
	check: ["starting"],
	healthy: ["checking"],
	unhealthy: ["starting", "checking"],
	switch: ["waiting"],
	switchBack: ["switched"],
	finish: ["switched", "finishing", "canary"],
	finished: ["finishing"],
	finishFailed: ["finishing"],
	cancel: ["starting", "checking", "waiting"],
	abort: ["canary"],
	fail: ["canary"],
};

const LABEL: Record<BlueGreenAction, string> = {
	start: "start a blue-green deploy",
	check: "check the new copy",
	healthy: "mark the new copy healthy",
	unhealthy: "fail the health check",
	switch: "switch traffic",
	switchBack: "switch back",
	finish: "finish",
	finished: "finish",
	finishFailed: "finish",
	cancel: "cancel",
	abort: "abort the canary",
	fail: "fail the canary",
};

const PHASE_TEXT: Record<BlueGreenPhase, string> = {
	idle: "no blue-green deploy is running",
	starting: "the new copy is starting",
	checking: "the new copy is being checked",
	waiting: "the new copy is waiting for you",
	canary: "a canary is moving traffic step by step",
	switched: "traffic is on the new copy",
	finishing: "the deploy is finishing",
	finished: "the last deploy has finished",
	switched_back: "traffic was switched back",
	cancelled: "the last deploy was cancelled",
	failed: "the last deploy failed",
};

export class BlueGreenStateError extends Error {}

/** The state machine: every phase change goes through here. */
export const transition = (
	phase: BlueGreenPhase,
	action: BlueGreenAction,
	options: { askBeforeSwitch?: boolean; canary?: boolean } = {},
): BlueGreenPhase => {
	if (!ALLOWED[action].includes(phase)) {
		throw new BlueGreenStateError(
			`Can't ${LABEL[action]}: ${PHASE_TEXT[phase]}.`,
		);
	}
	switch (action) {
		case "start":
			return "starting";
		case "check":
			return "checking";
		case "healthy":
			if (options.canary) return "canary";
			return options.askBeforeSwitch ? "waiting" : "switched";
		case "unhealthy":
			return "failed";
		case "switch":
			return "switched";
		case "switchBack":
			return "switched_back";
		case "finish":
			return "finishing";
		case "finished":
			return "finished";
		case "finishFailed":
			return "switched";
		case "cancel":
		case "abort":
			return "cancelled";
		case "fail":
			return "failed";
	}
};

export type GateSample = {
	desired: number;
	running: number;
	/** Tasks of the new copy that exited since it started. */
	failed: number;
	taskError?: string | null;
	usesHealthCheck: boolean;
	httpStatus?: number | null;
	httpError?: string | null;
};

export type GateState = { passes: number; reason: string | null };

export type GateVerdict = GateState & {
	verdict: "healthy" | "waiting" | "unhealthy";
};

export const GATE_PASSES = 3;
export const GATE_MAX_CRASHES = 3;

const sampleReason = (
	sample: GateSample,
	port: number | null,
	path: string,
) => {
	if (sample.running < sample.desired) {
		return sample.taskError
			? `${sample.running} of ${sample.desired} tasks running: ${sample.taskError}`
			: `${sample.running} of ${sample.desired} tasks running`;
	}
	if (sample.usesHealthCheck) return null;
	if (sample.httpStatus != null && sample.httpStatus < 500) return null;
	const where = `port ${port ?? "?"}${path}`;
	if (sample.httpStatus != null) {
		return `${where} answered ${sample.httpStatus}`;
	}
	return `${where} did not answer${sample.httpError ? `: ${sample.httpError}` : ""}`;
};

/**
 * One step of the health gate. The new copy passes when every task runs and,
 * without a Swarm health check, the HTTP probe answers below 500, several
 * times in a row. Swarm keeps a task in "starting" until its health check
 * passes, so running tasks already mean healthy when one is set.
 */
export const stepGate = (
	state: GateState,
	sample: GateSample,
	options: {
		elapsedMs: number;
		timeoutMs: number;
		port: number | null;
		path: string;
		passesNeeded?: number;
	},
): GateVerdict => {
	if (sample.failed >= GATE_MAX_CRASHES) {
		return {
			passes: 0,
			verdict: "unhealthy",
			reason: `The new copy stopped ${sample.failed} times${sample.taskError ? `: ${sample.taskError}` : ""}`,
		};
	}
	const reason =
		sample.desired > 0
			? sampleReason(sample, options.port, options.path)
			: "No tasks scheduled";
	const passes = reason ? 0 : state.passes + 1;
	if (passes >= (options.passesNeeded ?? GATE_PASSES)) {
		return { passes, verdict: "healthy", reason: null };
	}
	if (options.elapsedMs >= options.timeoutMs) {
		return {
			passes,
			verdict: "unhealthy",
			reason: `Not healthy after ${Math.round(options.timeoutMs / 1000)} s: ${reason ?? state.reason ?? "checks kept failing"}`,
		};
	}
	return { passes, verdict: "waiting", reason: reason ?? state.reason };
};

/** Reads the first HTTP status line busybox wget prints with -S. */
export const parseProbeOutput = (
	output: string,
): { status: number | null; error: string | null } => {
	const match = output.match(/HTTP\/\d(?:\.\d)?\s+(\d{3})/);
	if (match?.[1]) return { status: Number(match[1]), error: null };
	const line = output
		.split("\n")
		.map((l) => l.trim())
		.find((l) => l.startsWith("wget:"));
	return {
		status: null,
		error:
			line?.replace(/^wget:\s*/, "") || output.trim().slice(0, 200) || null,
	};
};

type DomainLike = {
	host: string;
	port: number | null;
	https: boolean;
	enabled?: boolean | null;
	certificateType?: string | null;
	customCertResolver?: string | null;
};

type PortLike = { publishMode: string | null; publishedPort: number };

type MountLike = { type: string };

export type BlueGreenChecks = {
	blockers: string[];
	warnings: string[];
	notes: string[];
	probePort: number | null;
	usesHealthCheck: boolean;
};

const hasHealthCheck = (healthCheck: unknown) => {
	const test = (healthCheck as { Test?: string[] } | null)?.Test;
	return Array.isArray(test) && test.length > 0 && test[0] !== "NONE";
};

/** What stops an app from running two copies side by side, and what to watch for. */
export const blueGreenChecks = (app: {
	modeSwarm?: Record<string, unknown> | null;
	ports: PortLike[];
	endpointSpecSwarm?: { Ports?: { PublishMode?: string }[] } | null;
	mounts: MountLike[];
	domains: DomainLike[];
	healthCheckSwarm?: unknown;
}): BlueGreenChecks => {
	const blockers: string[] = [];
	const warnings: string[] = [];
	const mode = app.modeSwarm ?? null;
	if (mode && ("Global" in mode || "GlobalJob" in mode)) {
		blockers.push(
			"The app runs in global mode, one task per node, so a second copy has nowhere to run.",
		);
	} else if (mode && "ReplicatedJob" in mode) {
		blockers.push("The app runs as a job, which serves no traffic to switch.");
	}
	const hostPorts = [
		...app.ports
			.filter((p) => p.publishMode === "host")
			.map((p) => p.publishedPort),
		...(app.endpointSpecSwarm?.Ports ?? [])
			.filter((p) => p.PublishMode === "host")
			.map(() => null),
	];
	if (hostPorts.length > 0) {
		const listed = hostPorts.filter((p): p is number => p != null);
		blockers.push(
			`The app publishes ${listed.length > 0 ? `port${listed.length === 1 ? "" : "s"} ${listed.join(", ")}` : "ports"} in host mode, which only one copy can hold.`,
		);
	}
	const usesHealthCheck = hasHealthCheck(app.healthCheckSwarm);
	const domains = app.domains.filter((d) => d.enabled !== false);
	const probePort = domains[0] ? domains[0].port || 80 : null;
	if (!usesHealthCheck && probePort === null) {
		blockers.push(
			"Add a domain or a Swarm health check, so the new copy can be checked before traffic moves to it.",
		);
	}
	if (app.ports.some((p) => p.publishMode !== "host")) {
		warnings.push(
			"Published ports stay on the old copy until the deploy finishes.",
		);
	}
	if (domains.length === 0 && usesHealthCheck) {
		warnings.push(
			"The app has no domains, so traffic moves only when the deploy finishes.",
		);
	}
	if (app.mounts.some((m) => m.type === "volume" || m.type === "bind")) {
		warnings.push(
			"Both copies share the app's volumes while they run side by side.",
		);
	}
	return {
		blockers,
		warnings,
		notes: [
			"Database migrations must work with the old and the new version, since both run for a while and you can switch back.",
		],
		probePort,
		usesHealthCheck,
	};
};

type ContainerTemplate = Extract<
	NonNullable<CreateServiceOptions["TaskTemplate"]>,
	{ ContainerSpec?: unknown }
>;

/**
 * The deploy's own spec with a new name. Traefik-facing labels and published
 * ports stay with the live copy: the next copy is reached only through the
 * file-provider routes Dokploy rewrites.
 */
export const nextServiceSpec = (
	settings: CreateServiceOptions,
	appName: string,
): CreateServiceOptions => {
	const template = settings.TaskTemplate as ContainerTemplate | undefined;
	const containerSpec = template?.ContainerSpec ?? {};
	const labels = Object.fromEntries(
		Object.entries(containerSpec.Labels ?? {}).filter(
			([key]) => !key.startsWith("traefik."),
		),
	);
	return {
		...settings,
		Name: nextServiceName(appName),
		Labels: { [BLUE_GREEN_LABEL]: "next" },
		TaskTemplate: {
			...template,
			ContainerSpec: {
				...containerSpec,
				Labels: { ...labels, [BLUE_GREEN_LABEL]: "next" },
			},
		},
		EndpointSpec: settings.EndpointSpec?.Mode
			? { Mode: settings.EndpointSpec.Mode }
			: undefined,
	};
};

const loadBalancerOf = (service: HttpService) =>
	"loadBalancer" in service ? service.loadBalancer : undefined;

const escapeRegex = (value: string) =>
	value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Which copy the app's domain services point at, read from its Traefik file. */
export const activeTargetFromConfig = (
	config: FileConfig | null | undefined,
	appName: string,
): BlueGreenTarget => {
	const next = new RegExp(
		`^https?://${escapeRegex(nextServiceName(appName))}(:|/|$)`,
	);
	for (const [name, service] of Object.entries(config?.http?.services ?? {})) {
		if (!name.startsWith(`${appName}-service-`)) continue;
		const servers = loadBalancerOf(service)?.servers ?? [];
		if (servers.some((server) => next.test(server.url ?? ""))) return "next";
	}
	return "live";
};

/**
 * The Swarm service whose image counts as "what runs": the next copy while it
 * carries traffic (a blue-green switch or a canary under way), else the app.
 */
export const servingServiceFor = (
	row: { phase: BlueGreenPhase; active: BlueGreenTarget } | null,
	appName: string,
) =>
	row &&
	(row.phase === "canary" ||
		(["switched", "finishing"].includes(row.phase) && row.active === "next"))
		? nextServiceName(appName)
		: appName;

export const serviceHostFor = (appName: string, target: BlueGreenTarget) =>
	target === "next" ? nextServiceName(appName) : appName;

/**
 * Points every domain service of the app at one copy. Only the host of each
 * server URL changes, so ports, paths, middlewares and TLS stay as they are
 * and switching back restores the file exactly.
 */
export const pointConfigAt = (
	config: FileConfig,
	appName: string,
	target: BlueGreenTarget,
): FileConfig => {
	const services = config.http?.services;
	if (!services) return config;
	const host = new RegExp(
		`^(https?://)${escapeRegex(appName)}(?:${escapeRegex(NEXT_SUFFIX)})?(?=:|/|$)`,
	);
	const to = serviceHostFor(appName, target);
	const nextServices = Object.fromEntries(
		Object.entries(services).map(([name, service]) => {
			const loadBalancer = loadBalancerOf(service);
			if (!name.startsWith(`${appName}-service-`) || !loadBalancer) {
				return [name, service];
			}
			const servers = (loadBalancer.servers ?? []).map((server) => ({
				...server,
				url: server.url.replace(host, `$1${to}`),
			})) as HttpLoadBalancerService["servers"];
			return [name, { ...service, loadBalancer: { ...loadBalancer, servers } }];
		}),
	);
	return { ...config, http: { ...config.http, services: nextServices } };
};

/** A temporary router that lets you open the next copy before it takes traffic. */
export const withPreviewRouter = (
	config: FileConfig,
	appName: string,
	preview: { host: string; port: number; domain?: DomainLike | null },
): FileConfig => {
	const name = previewRouterName(appName);
	const base: HttpRouter = {
		rule: `Host(\`${preview.host}\`)`,
		service: name,
		entryPoints: ["web"],
	};
	const routers: Record<string, HttpRouter> = {
		...(config.http?.routers ?? {}),
		[name]: base,
	};
	const domain = preview.domain;
	if (domain?.https) {
		routers[`${name}-secure`] = {
			...base,
			entryPoints: ["websecure"],
			tls:
				domain.certificateType === "custom" && domain.customCertResolver
					? { certResolver: domain.customCertResolver }
					: domain.certificateType === "letsencrypt"
						? { certResolver: "letsencrypt" }
						: {},
		};
	}
	return {
		...config,
		http: {
			...config.http,
			routers,
			services: {
				...(config.http?.services ?? {}),
				[name]: {
					loadBalancer: {
						servers: [
							{ url: `http://${nextServiceName(appName)}:${preview.port}` },
						],
						passHostHeader: true,
					},
				},
			},
		},
	};
};

export const withoutPreviewRouter = (
	config: FileConfig,
	appName: string,
): FileConfig => {
	const name = previewRouterName(appName);
	const routers = { ...(config.http?.routers ?? {}) };
	const services = { ...(config.http?.services ?? {}) };
	delete routers[name];
	delete routers[`${name}-secure`];
	delete services[name];
	return { ...config, http: { ...config.http, routers, services } };
};

/** The preview address: a wildcard base domain when set, else next-<first domain>. */
export const previewHostFor = (
	appName: string,
	options: { baseDomain?: string | null; firstHost?: string | null },
) => {
	if (options.baseDomain) {
		return `${nextServiceName(appName)
			.toLowerCase()
			.replace(/[^a-z0-9-]+/g, "-")
			.slice(0, 63)}.${options.baseDomain}`;
	}
	if (options.firstHost) return `next-${options.firstHost}`;
	return null;
};

/** Milliseconds left on the keep-warm timer, never negative. */
export const keepRemainingMs = (keepUntil: Date | null, now = Date.now()) =>
	keepUntil ? Math.max(0, keepUntil.getTime() - now) : null;

export type ResumeAction =
	| { kind: "none" }
	| { kind: "abort"; reason: string }
	| { kind: "timer"; inMs: number }
	| { kind: "step"; inMs: number }
	| { kind: "finish" };

/** What to do with a run Dokploy finds when it starts. */
export const resumeActionFor = (
	row: {
		phase: BlueGreenPhase;
		keepUntil: Date | null;
		canaryPaused?: boolean;
		stepStartedAt?: Date | null;
		canaryStepMinutes?: number;
	},
	now = Date.now(),
): ResumeAction => {
	switch (row.phase) {
		case "canary": {
			if (row.canaryPaused) return { kind: "none" };
			const due =
				(row.stepStartedAt?.getTime() ?? now) +
				(row.canaryStepMinutes ?? 0) * 60_000;
			return { kind: "step", inMs: Math.max(0, due - now) };
		}
		case "starting":
		case "checking":
			return {
				kind: "abort",
				reason:
					"Dokploy restarted during the health check. The live version was not touched.",
			};
		case "switched":
			return row.keepUntil
				? { kind: "timer", inMs: keepRemainingMs(row.keepUntil, now) ?? 0 }
				: { kind: "none" };
		case "finishing":
			return { kind: "finish" };
		default:
			return { kind: "none" };
	}
};
