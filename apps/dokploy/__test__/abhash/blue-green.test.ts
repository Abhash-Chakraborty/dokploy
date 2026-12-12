import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ApplicationNested, Domain } from "@dokploy/server";
import {
	activeTargetFromConfig,
	BlueGreenStateError,
	blueGreenChecks,
	nextServiceSpec,
	parseProbeOutput,
	pointConfigAt,
	previewHostFor,
	resumeActionFor,
	stepGate,
	transition,
	withoutPreviewRouter,
	withPreviewRouter,
} from "@dokploy/server/services/abhash/blue-green/logic";
import type { FileConfig } from "@dokploy/server/utils/traefik/file-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";

const app = "shop-web-a1b2c3";

const config = (): FileConfig => ({
	http: {
		routers: {
			[`${app}-router-1`]: {
				rule: "Host(`shop.example.com`)",
				service: `${app}-service-1`,
				middlewares: ["redirect-to-https"],
				entryPoints: ["web"],
			},
			[`${app}-router-websecure-1`]: {
				rule: "Host(`shop.example.com`)",
				service: `${app}-service-1`,
				middlewares: [`auth-${app}`, "abhash-1a2b3c4d-ratelimit@file"],
				entryPoints: ["websecure"],
				tls: { certResolver: "letsencrypt" },
			},
			[`${app}-router-2`]: {
				rule: "Host(`api.example.com`) && PathPrefix(`/v1`)",
				service: `${app}-service-2`,
				middlewares: [`stripprefix-${app}-2`],
				entryPoints: ["web"],
			},
		},
		services: {
			[`${app}-service-1`]: {
				loadBalancer: {
					servers: [{ url: `http://${app}:3000` }],
					passHostHeader: true,
				},
			},
			[`${app}-service-2`]: {
				loadBalancer: {
					servers: [{ url: `http://${app}:8080/internal` }],
					passHostHeader: true,
				},
			},
			"other-service": {
				loadBalancer: { servers: [{ url: `http://${app}:3000` }] },
			},
		},
	},
});

const urls = (c: FileConfig) =>
	Object.fromEntries(
		Object.entries(c.http?.services ?? {}).map(([name, service]) => [
			name,
			"loadBalancer" in service
				? service.loadBalancer?.servers.map((s) => s.url)
				: [],
		]),
	);

describe("state machine", () => {
	it("runs a deploy through to finished", () => {
		let phase = transition("idle", "start");
		expect(phase).toBe("starting");
		phase = transition(phase, "check");
		phase = transition(phase, "healthy");
		expect(phase).toBe("switched");
		phase = transition(phase, "finish");
		expect(phase).toBe("finishing");
		expect(transition(phase, "finished")).toBe("finished");
	});

	it("waits for a person when asked to", () => {
		const phase = transition("checking", "healthy", { askBeforeSwitch: true });
		expect(phase).toBe("waiting");
		expect(transition(phase, "switch")).toBe("switched");
		expect(transition(phase, "cancel")).toBe("cancelled");
	});

	it("goes back to switched when finishing fails, so traffic stays put", () => {
		expect(transition("finishing", "finishFailed")).toBe("switched");
	});

	it("refuses moves that make no sense, with a reason", () => {
		expect(() => transition("waiting", "switchBack")).toThrow(
			BlueGreenStateError,
		);
		expect(() => transition("switched", "cancel")).toThrow(
			/traffic is on the new copy/,
		);
		expect(() => transition("idle", "finish")).toThrow(/no blue-green deploy/);
		expect(() => transition("switched", "start")).toThrow(BlueGreenStateError);
	});

	it("lets a new deploy replace a copy that waits for you", () => {
		expect(transition("waiting", "start")).toBe("starting");
	});
});

describe("health gate", () => {
	const opts = { elapsedMs: 0, timeoutMs: 180_000, port: 3000, path: "/" };
	const ok = {
		desired: 2,
		running: 2,
		failed: 0,
		usesHealthCheck: false,
		httpStatus: 200,
	};

	it("needs several passes in a row", () => {
		let state = { passes: 0, reason: null as string | null };
		const first = stepGate(state, ok, opts);
		expect(first.verdict).toBe("waiting");
		state = first;
		state = stepGate(state, ok, opts);
		expect(stepGate(state, ok, opts).verdict).toBe("healthy");
	});

	it("counts any status below 500 as up and resets on a failure", () => {
		const s1 = stepGate(
			{ passes: 2, reason: null },
			{ ...ok, httpStatus: 404 },
			opts,
		);
		expect(s1.verdict).toBe("healthy");
		const s2 = stepGate(
			{ passes: 2, reason: null },
			{ ...ok, httpStatus: 502 },
			opts,
		);
		expect(s2).toMatchObject({ passes: 0, verdict: "waiting" });
		expect(s2.reason).toBe("port 3000/ answered 502");
	});

	it("waits for every task before probing", () => {
		const verdict = stepGate(
			{ passes: 0, reason: null },
			{ ...ok, running: 1, taskError: "no suitable node" },
			opts,
		);
		expect(verdict.reason).toBe("1 of 2 tasks running: no suitable node");
	});

	it("trusts the Swarm health check when one is set", () => {
		const verdict = stepGate(
			{ passes: 2, reason: null },
			{ ...ok, usesHealthCheck: true, httpStatus: null },
			opts,
		);
		expect(verdict.verdict).toBe("healthy");
	});

	it("fails on timeout with the last reason", () => {
		const verdict = stepGate(
			{ passes: 0, reason: null },
			{ ...ok, httpStatus: null, httpError: "Connection refused" },
			{ ...opts, elapsedMs: 181_000 },
		);
		expect(verdict.verdict).toBe("unhealthy");
		expect(verdict.reason).toBe(
			"Not healthy after 180 s: port 3000/ did not answer: Connection refused",
		);
	});

	it("fails fast when the new copy keeps crashing", () => {
		const verdict = stepGate(
			{ passes: 0, reason: null },
			{ ...ok, running: 0, failed: 3, taskError: "exit code 1" },
			opts,
		);
		expect(verdict).toMatchObject({ verdict: "unhealthy" });
		expect(verdict.reason).toContain("stopped 3 times: exit code 1");
	});

	it("reads busybox wget output", () => {
		expect(
			parseProbeOutput(
				"Connecting to shop-next:3000 (10.0.1.9:3000)\n  HTTP/1.1 200 OK\n  Content-Type: text/html\n",
			),
		).toEqual({ status: 200, error: null });
		expect(
			parseProbeOutput("wget: server returned error: HTTP/1.1 404 Not Found"),
		).toEqual({ status: 404, error: null });
		expect(
			parseProbeOutput(
				"wget: can't connect to remote host: Connection refused",
			),
		).toEqual({
			status: null,
			error: "can't connect to remote host: Connection refused",
		});
	});
});

describe("traefik rewrite", () => {
	it("points every domain service at the next copy and nothing else", () => {
		const switched = pointConfigAt(config(), app, "next");
		expect(urls(switched)).toEqual({
			[`${app}-service-1`]: [`http://${app}-next:3000`],
			[`${app}-service-2`]: [`http://${app}-next:8080/internal`],
			"other-service": [`http://${app}:3000`],
		});
		expect(switched.http?.routers).toEqual(config().http?.routers);
		expect(activeTargetFromConfig(switched, app)).toBe("next");
	});

	it("restores the file exactly on switch back", () => {
		const original = config();
		const back = pointConfigAt(
			pointConfigAt(original, app, "next"),
			app,
			"live",
		);
		expect(back).toEqual(original);
		expect(activeTargetFromConfig(back, app)).toBe("live");
	});

	it("leaves an app whose name is a prefix of another alone", () => {
		const c = config();
		const services = c.http?.services ?? {};
		services[`${app}-service-3`] = {
			loadBalancer: { servers: [{ url: `http://${app}x:3000` }] },
		};
		expect(urls(pointConfigAt(c, app, "next"))[`${app}-service-3`]).toEqual([
			`http://${app}x:3000`,
		]);
	});

	it("adds and removes a preview router without touching domains", () => {
		const original = config();
		const withPreview = withPreviewRouter(original, app, {
			host: "next-shop.example.com",
			port: 3000,
			domain: {
				host: "shop.example.com",
				port: 3000,
				https: true,
				certificateType: "letsencrypt",
			},
		});
		expect(
			withPreview.http?.routers?.[`${app}-bluegreen-preview-secure`],
		).toMatchObject({
			rule: "Host(`next-shop.example.com`)",
			tls: { certResolver: "letsencrypt" },
		});
		expect(urls(withPreview)[`${app}-bluegreen-preview`]).toEqual([
			`http://${app}-next:3000`,
		]);
		expect(activeTargetFromConfig(withPreview, app)).toBe("live");
		expect(withoutPreviewRouter(withPreview, app)).toEqual(original);
	});

	it("picks the preview host", () => {
		expect(
			previewHostFor(app, {
				baseDomain: "apps.example.com",
				firstHost: "shop.example.com",
			}),
		).toBe(`${app}-next.apps.example.com`);
		expect(previewHostFor(app, { firstHost: "shop.example.com" })).toBe(
			"next-shop.example.com",
		);
		expect(previewHostFor(app, {})).toBeNull();
	});
});

describe("refusal rules", () => {
	const base = {
		modeSwarm: null,
		ports: [],
		mounts: [],
		domains: [{ host: "shop.example.com", port: 3000, https: true }],
		healthCheckSwarm: null,
	};

	it("allows a plain web app and probes its first domain's port", () => {
		const checks = blueGreenChecks(base);
		expect(checks.blockers).toEqual([]);
		expect(checks.probePort).toBe(3000);
		expect(checks.notes[0]).toMatch(/migrations/);
	});

	it("refuses global mode and host-mode ports", () => {
		expect(
			blueGreenChecks({ ...base, modeSwarm: { Global: {} } }).blockers[0],
		).toMatch(/global mode/);
		expect(
			blueGreenChecks({
				...base,
				ports: [{ publishMode: "host", publishedPort: 25 }],
			}).blockers[0],
		).toMatch(/port 25 in host mode/);
	});

	it("refuses when there is nothing to check the new copy with", () => {
		expect(blueGreenChecks({ ...base, domains: [] }).blockers[0]).toMatch(
			/Add a domain or a Swarm health check/,
		);
		const withCheck = blueGreenChecks({
			...base,
			domains: [],
			healthCheckSwarm: { Test: ["CMD", "true"] },
		});
		expect(withCheck.blockers).toEqual([]);
		expect(withCheck.usesHealthCheck).toBe(true);
	});

	it("warns, but allows, volumes and ingress ports", () => {
		const checks = blueGreenChecks({
			...base,
			mounts: [{ type: "volume" }],
			ports: [{ publishMode: "ingress", publishedPort: 8080 }],
		});
		expect(checks.blockers).toEqual([]);
		expect(checks.warnings).toHaveLength(2);
	});
});

describe("next copy spec", () => {
	it("keeps the deploy's spec but drops Traefik labels and published ports", () => {
		const spec = nextServiceSpec(
			{
				Name: app,
				TaskTemplate: {
					ContainerSpec: {
						Image: `${app}:latest`,
						Env: ["A=1"],
						Labels: { "traefik.enable": "true", "dokploy.app": "x" },
					},
					Resources: { Limits: { MemoryBytes: 1 } },
				},
				Mode: { Replicated: { Replicas: 3 } },
				EndpointSpec: { Ports: [{ TargetPort: 80, PublishedPort: 8080 }] },
			},
			app,
		);
		expect(spec.Name).toBe(`${app}-next`);
		expect(spec.Mode).toEqual({ Replicated: { Replicas: 3 } });
		expect(
			(spec.TaskTemplate as { ContainerSpec?: { Env?: string[] } })
				?.ContainerSpec?.Env,
		).toEqual(["A=1"]);
		expect(
			(spec.TaskTemplate as { ContainerSpec?: { Labels?: object } })
				?.ContainerSpec?.Labels,
		).toEqual({
			"dokploy.app": "x",
			"com.abhash.blue-green": "next",
		});
		expect(spec.EndpointSpec).toBeUndefined();
	});
});

describe("resume after a restart", () => {
	const now = Date.parse("2026-12-12T10:00:00Z");

	it("restarts the keep-warm timer with the time left", () => {
		expect(
			resumeActionFor(
				{ phase: "switched", keepUntil: new Date(now + 90_000) },
				now,
			),
		).toEqual({ kind: "timer", inMs: 90_000 });
		expect(
			resumeActionFor({ phase: "switched", keepUntil: new Date(now - 1) }, now),
		).toEqual({ kind: "timer", inMs: 0 });
	});

	it("undoes a health check and reruns a finish", () => {
		expect(
			resumeActionFor({ phase: "checking", keepUntil: null }, now).kind,
		).toBe("abort");
		expect(
			resumeActionFor({ phase: "finishing", keepUntil: null }, now),
		).toEqual({
			kind: "finish",
		});
		expect(resumeActionFor({ phase: "waiting", keepUntil: null }, now)).toEqual(
			{
				kind: "none",
			},
		);
	});
});

describe("domain writes during a switch", () => {
	let cwd: string;

	beforeEach(() => {
		cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dokploy-bg-"));
		fs.mkdirSync(path.join(cwd, ".docker/traefik/dynamic"), {
			recursive: true,
		});
		vi.spyOn(process, "cwd").mockReturnValue(cwd);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		fs.rmSync(cwd, { recursive: true, force: true });
	});

	const domain = (uniqueConfigKey: number): Domain =>
		({
			applicationId: "app-1",
			certificateType: "none",
			host: `d${uniqueConfigKey}.example.com`,
			https: false,
			path: null,
			port: 4000,
			customEntrypoint: null,
			domainType: "application",
			uniqueConfigKey,
			internalPath: "/",
			stripPath: false,
			middlewares: null,
			enabled: true,
		}) as unknown as Domain;

	const file = () => path.join(cwd, ".docker/traefik/dynamic", `${app}.yml`);

	it.each([
		["next", `http://${app}-next:4000`],
		["live", `http://${app}:4000`],
	])("a new domain follows the active copy (%s)", async (active, url) => {
		const { manageDomain } = await import("@dokploy/server");
		fs.writeFileSync(
			file(),
			stringify(
				pointConfigAt(config(), app, active === "next" ? "next" : "live"),
			),
		);
		await manageDomain(
			{
				appName: app,
				serverId: null,
				redirects: [],
				security: [],
			} as unknown as ApplicationNested,
			domain(3),
		);
		const written = parse(fs.readFileSync(file(), "utf8")) as FileConfig;
		const service = written.http?.services?.[`${app}-service-3`];
		expect(
			service &&
				"loadBalancer" in service &&
				service.loadBalancer?.servers[0].url,
		).toBe(url);
	});
});
