import type { FileConfig } from "@dokploy/server/utils/traefik/file-types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
const store = vi.hoisted(() => ({
	row: null as Record<string, unknown> | null,
	config: null as unknown,
	accessLog: "",
	releaseState: "failed",
	removed: [] as string[],
}));

vi.mock("@dokploy/server/db", () => {
	const update = () => {
		const chain = {
			set: (values: Record<string, unknown>) => {
				store.row = { ...store.row, ...values };
				return chain;
			},
			where: () => chain,
			returning: async () => [store.row],
		};
		return chain;
	};
	const insert = () => ({
		values: () => ({ onConflictDoUpdate: async () => undefined }),
	});
	return {
		db: {
			update,
			insert,
			query: {
				abhashBlueGreen: { findFirst: async () => store.row },
				abhashTraefikMiddleware: { findMany: async () => [] },
			},
		},
	};
});

vi.mock("@dokploy/server/utils/process/execAsync", () => ({
	execAsync: async () => ({ stdout: "", stderr: "" }),
	execAsyncRemote: async () => ({ stdout: "", stderr: "" }),
	sleep: async () => undefined,
}));

const docker = {
	createService: vi.fn(async (...args: unknown[]) => {
		const spec = args.at(-1) as { Name: string };
		calls.push(`create:${spec.Name}`);
		store.removed = store.removed.filter((n) => n !== spec.Name);
	}),
	listTasks: async () => [
		{
			Status: {
				State: store.releaseState,
				Err: "task: non-zero exit (1)",
				ContainerStatus: {
					ExitCode: store.releaseState === "complete" ? 0 : 1,
				},
			},
		},
	],
	getService: (name: string) => ({
		inspect: async () => {
			if (store.removed.includes(name)) throw new Error("no such service");
			return { name };
		},
		remove: async () => {
			calls.push(`remove:${name}`);
			store.removed.push(name);
		},
		logs: async () => Buffer.from("migrating\n"),
	}),
};

vi.mock("@dokploy/server/utils/servers/remote-docker", () => ({
	getRemoteDocker: async () => docker,
}));

vi.mock("@dokploy/server/utils/builders", async (importOriginal) => ({
	...(await importOriginal<object>()),
	buildApplicationServiceSettings: async () => ({
		settings: {
			Name: "shop-web",
			TaskTemplate: { ContainerSpec: { Image: "shop-web:latest" } },
		},
		authConfig: null,
		docker,
	}),
	mechanizeDockerContainer: vi.fn(async () => {
		calls.push("update-live");
	}),
}));

vi.mock(
	"@dokploy/server/utils/traefik/application",
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		loadOrCreateConfig: () => structuredClone(store.config),
		readMonitoringConfig: async () => store.accessLog,
		writeAppTraefikConfig: async (config: FileConfig) => {
			calls.push("write");
			store.config = config;
		},
	}),
);

vi.mock("@dokploy/server/services/abhash/builds/default-registry", () => ({
	withDefaultRegistry: async <T>(value: T) => value,
}));

vi.mock("@dokploy/server/services/application", () => ({
	findApplicationById: async () => app,
}));

vi.mock("@dokploy/server/services/deployment", () => ({
	findDeploymentById: async () => ({ logPath: "/tmp/x.log" }),
	updateDeployment: vi.fn(async (_id: string, values: unknown) => {
		calls.push(`deployment:${JSON.stringify(values)}`);
	}),
}));

const appName = "shop-web";

const liveConfig = (): FileConfig => ({
	http: {
		services: {
			[`${appName}-service-1`]: {
				loadBalancer: {
					servers: [{ url: `http://${appName}:3000` }],
					passHostHeader: true,
				},
			},
		},
	},
});

const app = {
	applicationId: "app-1",
	appName,
	serverId: null,
	domains: [],
	ports: [],
	mounts: [],
	registryId: null,
	buildRegistryId: null,
	rollbackRegistryId: null,
} as unknown as Parameters<
	typeof import("@dokploy/server/services/abhash/blue-green")["startWithStrategy"]
>[0];

describe("release command", () => {
	beforeEach(() => {
		calls.length = 0;
		store.removed = [];
		store.config = liveConfig();
	});

	it("stops the deploy before any copy starts or traffic moves", async () => {
		const { startWithStrategy } = await import(
			"@dokploy/server/services/abhash/blue-green"
		);
		store.releaseState = "failed";
		store.row = {
			applicationId: "app-1",
			strategy: "blue_green",
			enabled: true,
			releaseCommand: "npm run migrate",
			releaseTimeoutSeconds: 60,
			phase: "idle",
			events: [],
		};
		const rolling = vi.fn(async () => undefined);
		await expect(
			startWithStrategy(
				app,
				{ deploymentId: "d1", logPath: "/tmp/x" },
				null,
				rolling,
			),
		).rejects.toThrow("exited with code 1");
		expect(rolling).not.toHaveBeenCalled();
		expect(calls).toContain(`create:${appName}-release`);
		expect(calls).not.toContain(`create:${appName}-next`);
		expect(calls).not.toContain("write");
		const removed = calls.lastIndexOf(`remove:${appName}-release`);
		expect(removed).toBeGreaterThan(calls.indexOf(`create:${appName}-release`));
		expect(
			calls.slice(removed + 1).every((c) => c.startsWith("deployment:")),
		).toBe(true);
		expect(calls.at(-1)).toContain("Release command failed");
		expect(store.row).toMatchObject({ phase: "idle" });
	});

	it("runs before the rolling update when it succeeds", async () => {
		const { startWithStrategy } = await import(
			"@dokploy/server/services/abhash/blue-green"
		);
		store.releaseState = "complete";
		store.row = {
			applicationId: "app-1",
			strategy: "rolling",
			enabled: false,
			releaseCommand: "npm run migrate",
			releaseTimeoutSeconds: 60,
			phase: "idle",
			events: [],
		};
		const rolling = vi.fn(async () => {
			calls.push("rolling");
		});
		await startWithStrategy(
			app,
			{ deploymentId: "d1", logPath: "/tmp/x" },
			null,
			rolling,
		);
		expect(calls.indexOf(`create:${appName}-release`)).toBeLessThan(
			calls.indexOf("rolling"),
		);
	});
});

describe("canary steps", () => {
	const canaryRow = (extra: Record<string, unknown> = {}) => ({
		applicationId: "app-1",
		strategy: "canary",
		enabled: true,
		phase: "canary",
		active: "live",
		canarySteps: [5, 25, 50, 100],
		canaryStep: 0,
		canaryWeight: 5,
		canaryPaused: false,
		canaryStepMinutes: 3,
		canarySticky: false,
		canaryMaxErrorPercent: 1,
		canaryErrorRatio: 2,
		canaryLatencyRatio: 1.5,
		canaryMinRequests: 2,
		canaryLowTraffic: "continue",
		drainSeconds: 0,
		deploymentId: "d1",
		stepStartedAt: new Date(Date.now() - 180_000),
		points: [],
		events: [],
		...extra,
	});

	beforeEach(async () => {
		calls.length = 0;
		store.removed = [];
		const { withCanaryWeights } = await import(
			"@dokploy/server/services/abhash/blue-green"
		);
		store.config = withCanaryWeights(liveConfig(), appName, 5);
	});

	const entries = (side: "live" | "next", status: number, count: number) =>
		Array.from({ length: count }, () =>
			JSON.stringify({
				StartUTC: new Date(Date.now() - 60_000).toISOString(),
				ServiceName: `${appName}-canary-${side}-1@file`,
				DownstreamStatus: status,
				Duration: 50_000_000,
			}),
		).join("\n");

	it("rolls back in one write when the new copy errors", async () => {
		const { runCanaryStep } = await import(
			"@dokploy/server/services/abhash/blue-green"
		);
		store.row = canaryRow();
		store.accessLog = `${entries("live", 200, 10)}\n${entries("next", 500, 5)}`;
		await runCanaryStep("app-1");
		expect(calls.filter((c) => c === "write")).toHaveLength(1);
		expect(store.config).toEqual(liveConfig());
		expect(calls).toContain(`remove:${appName}-next`);
		expect(
			calls.some((c) => c.startsWith('deployment:{"status":"error"')),
		).toBe(true);
		expect(store.row).toMatchObject({ phase: "failed", active: "live" });
		const points = store.row?.points as { verdict?: string }[];
		expect(points.at(-1)?.verdict).toBe("fail");
	});

	it("moves to the next weight when the step passes", async () => {
		const { runCanaryStep, canaryWeightFromConfig } = await import(
			"@dokploy/server/services/abhash/blue-green"
		);
		store.row = canaryRow();
		store.accessLog = `${entries("live", 200, 10)}\n${entries("next", 200, 5)}`;
		await runCanaryStep("app-1");
		expect(canaryWeightFromConfig(store.config as FileConfig, appName)).toBe(
			25,
		);
		expect(store.row).toMatchObject({ phase: "canary", canaryStep: 1 });
	});

	it("does nothing while paused", async () => {
		const { runCanaryStep } = await import(
			"@dokploy/server/services/abhash/blue-green"
		);
		store.row = canaryRow({ canaryPaused: true });
		await runCanaryStep("app-1");
		expect(calls).toEqual([]);
	});
});
