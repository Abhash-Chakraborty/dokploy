import {
	resumeActionFor,
	servingServiceFor,
	transition,
} from "@dokploy/server/services/abhash/blue-green/logic";
import {
	firstCanaryStep,
	judgeCanary,
	nextCanaryStep,
	normalizeCanarySteps,
	releaseJobSpec,
	releaseVerdict,
	stopGracePeriodFor,
	summarizeAccessLog,
	withCanaryWeights,
	withoutCanary,
} from "@dokploy/server/services/abhash/blue-green/rollout-logic";
import type { FileConfig } from "@dokploy/server/utils/traefik/file-types";
import { describe, expect, it } from "vitest";

const appName = "shop-web";

const config = (): FileConfig => ({
	http: {
		routers: {
			[`${appName}-router-1`]: {
				rule: "Host(`shop.example.com`)",
				service: `${appName}-service-1`,
				entryPoints: ["web"],
			},
			[`${appName}-router-2`]: {
				rule: "Host(`api.example.com`)",
				service: `${appName}-service-2`,
				entryPoints: ["websecure"],
			},
		},
		services: {
			[`${appName}-service-1`]: {
				loadBalancer: {
					servers: [{ url: `http://${appName}:3000` }],
					passHostHeader: true,
				},
			},
			[`${appName}-service-2`]: {
				loadBalancer: {
					servers: [{ url: `http://${appName}:8080/` }],
					passHostHeader: false,
				},
			},
			"other-app-service-1": {
				loadBalancer: { servers: [{ url: "http://other-app:80" }] },
			},
		},
	},
});

describe("canary weight schedule", () => {
	it("sorts, dedupes and always ends at 100", () => {
		expect(normalizeCanarySteps([50, 5, 25, 5])).toEqual([5, 25, 50, 100]);
		expect(normalizeCanarySteps([0, 150, 10])).toEqual([10, 100]);
		expect(normalizeCanarySteps([])).toEqual([100]);
	});

	it("walks the default steps and finishes at 100", () => {
		const steps = [5, 25, 50, 100];
		expect(firstCanaryStep(steps)).toEqual({
			kind: "weight",
			step: 0,
			weight: 5,
		});
		expect(nextCanaryStep(steps, 0)).toEqual({
			kind: "weight",
			step: 1,
			weight: 25,
		});
		expect(nextCanaryStep(steps, 1)).toEqual({
			kind: "weight",
			step: 2,
			weight: 50,
		});
		expect(nextCanaryStep(steps, 2)).toEqual({ kind: "finish" });
	});

	it("finishes straight away when the only step is 100", () => {
		expect(firstCanaryStep([100])).toEqual({ kind: "finish" });
	});
});

const side = (requests: number, errors: number, p95Ms: number | null) => ({
	requests,
	errors,
	errorRate: requests ? errors / requests : 0,
	p95Ms,
});

const thresholds = {
	maxErrorPercent: 1,
	errorRatio: 2,
	latencyRatio: 1.5,
	minRequests: 20,
	lowTraffic: "continue" as const,
};

describe("canary analysis", () => {
	it("passes when the new copy matches live", () => {
		const v = judgeCanary(
			{ live: side(400, 2, 100), next: side(100, 0, 110) },
			thresholds,
		);
		expect(v.verdict).toBe("pass");
	});

	it("fails on a 5xx rate over max(1%, 2x live)", () => {
		const v = judgeCanary(
			{ live: side(400, 2, 100), next: side(100, 3, 100) },
			thresholds,
		);
		expect(v.verdict).toBe("fail");
		expect(v.reason).toContain("3.0%");
	});

	it("uses 2x live when live itself errors more than 1%", () => {
		const live = side(400, 20, 100);
		expect(
			judgeCanary({ live, next: side(100, 9, 100) }, thresholds).verdict,
		).toBe("pass");
		expect(
			judgeCanary({ live, next: side(100, 11, 100) }, thresholds).verdict,
		).toBe("fail");
	});

	it("fails on a p95 over 1.5x live", () => {
		const v = judgeCanary(
			{ live: side(400, 0, 200), next: side(100, 0, 320) },
			thresholds,
		);
		expect(v.verdict).toBe("fail");
		expect(v.reason).toContain("320 ms");
	});

	it("ignores a slower p95 below the 20 ms gap", () => {
		expect(
			judgeCanary({ live: side(400, 0, 4), next: side(100, 0, 9) }, thresholds)
				.verdict,
		).toBe("pass");
	});

	it("continues or holds below the minimum request count", () => {
		const stats = { live: side(400, 0, 100), next: side(5, 5, 900) };
		expect(judgeCanary(stats, thresholds).verdict).toBe("low");
		expect(
			judgeCanary(stats, { ...thresholds, lowTraffic: "hold" }).verdict,
		).toBe("hold");
	});

	it("judges on the absolute limit alone when live had no traffic", () => {
		const live = side(0, 0, null);
		expect(
			judgeCanary({ live, next: side(100, 1, 5000) }, thresholds).verdict,
		).toBe("pass");
		const failed = judgeCanary({ live, next: side(100, 2, 50) }, thresholds);
		expect(failed.verdict).toBe("fail");
		expect(failed.reason).toContain("limit was 1.0%");
	});

	it("counts each copy from Traefik's JSON access log", () => {
		const at = "2026-12-12T10:00:30Z";
		const line = (entry: Record<string, unknown>) =>
			JSON.stringify({ StartUTC: at, Duration: 100_000_000, ...entry });
		const log = [
			line({
				ServiceName: `${appName}-canary-next-1@file`,
				DownstreamStatus: 200,
			}),
			line({
				ServiceName: `${appName}-canary-next-1@file`,
				DownstreamStatus: 502,
				Duration: 300_000_000,
			}),
			line({ ServiceAddr: `${appName}:3000`, DownstreamStatus: 200 }),
			line({ ServiceAddr: `${appName}-next:3000`, DownstreamStatus: 200 }),
			line({ ServiceAddr: "other-app:80", DownstreamStatus: 500 }),
			JSON.stringify({
				StartUTC: "2026-12-12T09:00:00Z",
				ServiceAddr: `${appName}-next:3000`,
				DownstreamStatus: 500,
			}),
			"not json",
		].join("\n");
		const stats = summarizeAccessLog(log, appName, {
			from: new Date("2026-12-12T10:00:00Z"),
			to: new Date("2026-12-12T10:01:00Z"),
		});
		expect(stats.next).toMatchObject({ requests: 3, errors: 1, p95Ms: 300 });
		expect(stats.live).toMatchObject({ requests: 1, errors: 0, p95Ms: 100 });
	});
});

describe("weighted Traefik config", () => {
	it("splits every domain service of the app and leaves others alone", () => {
		const split = withCanaryWeights(config(), appName, 25, { sticky: true });
		const services = split.http?.services ?? {};
		expect(services[`${appName}-service-1`]).toEqual({
			weighted: {
				services: [
					{ name: `${appName}-canary-live-1`, weight: 75 },
					{ name: `${appName}-canary-next-1`, weight: 25 },
				],
				sticky: { cookie: { name: "shop-web_canary", httpOnly: true } },
			},
		});
		expect(services[`${appName}-canary-next-2`]).toEqual({
			loadBalancer: {
				servers: [{ url: `http://${appName}-next:8080/` }],
				passHostHeader: false,
			},
		});
		expect(services["other-app-service-1"]).toEqual(
			config().http?.services?.["other-app-service-1"],
		);
		expect(split.http?.routers).toEqual(config().http?.routers);
	});

	it("only changes weights on later steps", () => {
		const first = withCanaryWeights(config(), appName, 5);
		const second = withCanaryWeights(first, appName, 50);
		const weighted = second.http?.services?.[`${appName}-service-1`] as {
			weighted: { services: { weight: number }[] };
		};
		expect(weighted.weighted.services.map((s) => s.weight)).toEqual([50, 50]);
		expect(second.http?.services?.[`${appName}-canary-live-1`]).toEqual(
			config().http?.services?.[`${appName}-service-1`],
		);
	});

	it("restores the original file exactly", () => {
		const split = withCanaryWeights(
			withCanaryWeights(config(), appName, 5, { sticky: true }),
			appName,
			50,
		);
		expect(withoutCanary(split, appName, "live")).toEqual(config());
	});

	it("can hand every domain to the next copy in one change", () => {
		const moved = withoutCanary(
			withCanaryWeights(config(), appName, 50),
			appName,
			"next",
		);
		const services = moved.http?.services ?? {};
		expect(Object.keys(services).sort()).toEqual(
			Object.keys(config().http?.services ?? {}).sort(),
		);
		expect(services[`${appName}-service-1`]).toEqual({
			loadBalancer: {
				servers: [{ url: `http://${appName}-next:3000` }],
				passHostHeader: true,
			},
		});
	});
});

describe("release command", () => {
	const settings = {
		Name: appName,
		authconfig: { username: "u" },
		TaskTemplate: {
			ContainerSpec: {
				Image: "registry/shop:latest",
				Env: ["A=1"],
				HealthCheck: { Test: ["CMD", "true"] },
				Labels: { "traefik.enable": "true", keep: "yes" },
			},
			Networks: [{ Target: "dokploy-network" }],
		},
		EndpointSpec: { Ports: [{ TargetPort: 80, PublishedPort: 8080 }] },
		Mode: { Replicated: { Replicas: 2 } },
	} as unknown as Parameters<typeof releaseJobSpec>[0];

	it("runs once with the new image, env and networks, without ports", () => {
		const spec = releaseJobSpec(settings, appName, "npm run migrate");
		const container = (
			spec.TaskTemplate as { ContainerSpec: Record<string, unknown> }
		).ContainerSpec;
		expect(spec.Name).toBe(`${appName}-release`);
		expect(container.Image).toBe("registry/shop:latest");
		expect(container.Env).toEqual(["A=1"]);
		expect(container.Command).toEqual(["sh", "-c", "npm run migrate"]);
		expect(container).not.toHaveProperty("HealthCheck");
		expect(container.Labels).not.toHaveProperty("traefik.enable");
		expect(spec.TaskTemplate).toMatchObject({
			Networks: [{ Target: "dokploy-network" }],
			RestartPolicy: { Condition: "none" },
		});
		expect(spec.Mode).toEqual({
			ReplicatedJob: { MaxConcurrent: 1, TotalCompletions: 1 },
		});
		expect(spec).not.toHaveProperty("EndpointSpec");
		expect(spec).not.toHaveProperty("authconfig");
	});

	it("passes on exit 0 and fails on an exit code or a timeout", () => {
		expect(
			releaseVerdict({ state: "complete", exitCode: 0, error: null }, 1, 10),
		).toEqual({ kind: "ok" });
		const failed = releaseVerdict(
			{ state: "failed", exitCode: 3, error: "task: non-zero exit (3)" },
			1,
			10,
		);
		expect(failed.kind).toBe("failed");
		expect(failed.kind === "failed" && failed.reason).toContain("code 3");
		expect(
			releaseVerdict({ state: "running", exitCode: null, error: null }, 5, 10),
		).toEqual({ kind: "running" });
		expect(
			releaseVerdict({ state: "running", exitCode: null, error: null }, 10, 10)
				.kind,
		).toBe("failed");
	});
});

describe("draining", () => {
	it("defaults StopGracePeriod to 30 s only when the app set none", () => {
		expect(stopGracePeriodFor(null)).toBe(30_000_000_000);
		expect(stopGracePeriodFor(undefined)).toBe(30_000_000_000);
		expect(stopGracePeriodFor(0)).toBe(0);
		expect(stopGracePeriodFor(5_000_000_000)).toBe(5_000_000_000);
	});
});

describe("promote image source", () => {
	it("reads the next copy while it has traffic", () => {
		expect(
			servingServiceFor({ phase: "switched", active: "next" }, appName),
		).toBe(`${appName}-next`);
		expect(
			servingServiceFor({ phase: "canary", active: "live" }, appName),
		).toBe(`${appName}-next`);
		expect(
			servingServiceFor({ phase: "finishing", active: "next" }, appName),
		).toBe(`${appName}-next`);
		expect(
			servingServiceFor({ phase: "waiting", active: "live" }, appName),
		).toBe(appName);
		expect(
			servingServiceFor({ phase: "finished", active: "live" }, appName),
		).toBe(appName);
		expect(servingServiceFor(null, appName)).toBe(appName);
	});
});

describe("canary state and resume", () => {
	it("goes from checking to canary, then finishes, aborts or fails", () => {
		expect(transition("checking", "healthy", { canary: true })).toBe("canary");
		expect(transition("canary", "finish")).toBe("finishing");
		expect(transition("canary", "abort")).toBe("cancelled");
		expect(transition("canary", "fail")).toBe("failed");
		expect(() => transition("switched", "abort")).toThrow();
	});

	it("leaves a paused canary paused after a restart", () => {
		expect(
			resumeActionFor({
				phase: "canary",
				keepUntil: null,
				canaryPaused: true,
				stepStartedAt: new Date(0),
				canaryStepMinutes: 3,
			}),
		).toEqual({ kind: "none" });
	});

	it("runs the next check when the step's time is due", () => {
		const now = Date.parse("2026-12-12T10:00:00Z");
		const row = {
			phase: "canary" as const,
			keepUntil: null,
			canaryPaused: false,
			canaryStepMinutes: 3,
		};
		expect(
			resumeActionFor({ ...row, stepStartedAt: new Date(now - 60_000) }, now),
		).toEqual({ kind: "step", inMs: 120_000 });
		expect(
			resumeActionFor({ ...row, stepStartedAt: new Date(now - 600_000) }, now),
		).toEqual({ kind: "step", inMs: 0 });
	});
});
