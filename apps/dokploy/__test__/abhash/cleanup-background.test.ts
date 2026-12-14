import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };

const store = vi.hoisted(() => ({
	jobs: [] as Row[],
	runs: [] as Row[],
	nextId: 0,
}));

// Every job update in these tests targets the newest job row; drizzle's
// where clause isn't evaluated by this fake.
vi.mock("@dokploy/server/db", () => ({
	db: {
		insert: () => ({
			values: (values: Record<string, unknown>) => ({
				returning: async () => {
					const row: Row = {
						id: `row-${++store.nextId}`,
						createdAt: new Date(),
						startedAt: null,
						finishedAt: null,
						error: null,
						result: null,
						status: "done",
						freed: {},
						freedBytes: 0,
						message: null,
						diskBefore: null,
						diskAfter: null,
						...values,
					};
					("type" in values ? store.jobs : store.runs).push(row);
					return [row];
				},
			}),
		}),
		update: () => ({
			set: (values: Record<string, unknown>) => ({
				where: () => {
					const row = store.jobs.at(-1);
					if (row) Object.assign(row, values);
					return Object.assign(Promise.resolve(), {
						returning: async () => (row ? [row] : []),
					});
				},
			}),
		}),
		query: {
			abhashJob: {
				findFirst: async () => store.jobs.at(-1),
			},
		},
	},
	dbUrl: "postgres://mock",
}));

vi.mock("@dokploy/server/services/abhash/flags", () => ({
	getSetting: async (_key: string, fallback: unknown) => fallback,
	setSetting: async () => {},
	isFlagEnabled: async () => false,
}));

vi.mock("@dokploy/server/services/abhash/jobs/logs", () => ({
	createJobLogger: () => async () => {},
	removeJobLog: async () => {},
}));

vi.mock("@dokploy/server/services/abhash/jobs/worker", () => ({
	areJobWorkersRunning: () => false,
}));

const enqueued = vi.hoisted(() => [] as unknown[]);
vi.mock("@dokploy/server/services/abhash/agents/approvals", () => ({
	enqueueJobForActor: async (type: string, input: unknown) => {
		enqueued.push({ type, input });
		return { job: { id: "queued-1" }, approval: null };
	},
}));

vi.mock("@dokploy/server/services/abhash/upkeep/tidy", () => ({
	runTidy: async () => {},
	runTidyStep: async () => {},
	tidyPreview: async () => ({}),
	getTidyPolicy: async () => ({ enabled: true, containerLogMaxMb: 150 }),
	tidyStepOn: () => true,
}));

vi.mock("@dokploy/server/utils/docker/disk-usage-cache", () => ({
	forgetDockerOutput: () => {},
}));

const host = vi.hoisted(() => ({
	percent: 90,
	measureFails: false,
	gate: null as Promise<void> | null,
	imagesError: null as string | null,
	imagesScript: "",
}));

vi.mock("@dokploy/server/utils/process/execAsync", async () => {
	const { MEASURE_SCRIPT } = await import(
		"@dokploy/server/services/abhash/cleanup/pressure"
	);
	return {
		execAsyncRemote: async () => ({ stdout: "", stderr: "" }),
		execAsync: async (command: string) => {
			if (command === MEASURE_SCRIPT) {
				if (host.measureFails) throw new Error("Could not read the disk usage");
				const used = host.percent * 1024 * 1024;
				return { stdout: `${used} ${100 * 1024 * 1024} ${host.percent}` };
			}
			if (command.includes("docker builder prune")) {
				if (host.gate) await host.gate;
				host.percent -= 3;
			}
			if (command === host.imagesScript && host.imagesError) {
				throw new Error(host.imagesError);
			}
			return { stdout: "", stderr: "" };
		},
	};
});

const {
	CleanupBusyError,
	cancelInProcess,
	currentCleanup,
	startCleanup,
	imagesScriptFor,
} = await (async () => {
	const runs = await import("@dokploy/server/services/abhash/cleanup/runs");
	const { cancelInProcess } = await import(
		"@dokploy/server/services/abhash/jobs/inline"
	);
	const { imagesScript } = await import(
		"@dokploy/server/services/abhash/cleanup/pressure"
	);
	// Servers clean untagged images by default, so that is the images command.
	const { DANGLING_IMAGES_SCRIPT } = await import(
		"@dokploy/server/services/abhash/cleanup/steps"
	);
	void imagesScript;
	return {
		...runs,
		cancelInProcess,
		imagesScriptFor: DANGLING_IMAGES_SCRIPT,
	};
})();

const user = { type: "user" as const, id: "u-1", name: "a@example.com" };
const input = {
	organizationId: "org-1",
	serverId: null,
	serverName: "Dokploy host",
};

const settled = () =>
	vi.waitFor(
		() => {
			const status = store.jobs.at(-1)?.status;
			if (status === "running" || status === "queued") {
				throw new Error("still running");
			}
		},
		{ timeout: 2000, interval: 5 },
	);

beforeEach(() => {
	store.jobs.length = 0;
	store.runs.length = 0;
	enqueued.length = 0;
	Object.assign(host, {
		percent: 90,
		measureFails: false,
		gate: null,
		imagesError: null,
		imagesScript: imagesScriptFor,
	});
});

describe("Clean now in the background", () => {
	it("returns at once and shows the running step while it works", async () => {
		let open = () => {};
		host.gate = new Promise<void>((resolve) => {
			open = resolve;
		});
		const started = await startCleanup(input, user);
		expect(started.jobId).toBe(store.jobs[0]?.id);

		await vi.waitFor(async () => {
			const view = await currentCleanup("org-1", null);
			expect(view?.status).toBe("running");
			expect(view?.progress.steps[0]).toMatchObject({
				category: "buildCache",
				status: "running",
			});
		});
		const view = await currentCleanup("org-1", null);
		expect(view?.progress.diskBefore).toBe(90);
		expect(view?.progress.threshold).toBe(85);

		open();
		await settled();
		const done = await currentCleanup("org-1", null);
		expect(done?.status).toBe("succeeded");
		expect(done?.progress.finished).toBe(true);
		expect(done?.progress.steps[0]).toMatchObject({
			status: "done",
			freedBytes: 3 * 1024 ** 3,
		});
		expect(done?.progress.diskNow).toBe(87);
		expect(done?.progress.runId).toBe(store.runs[0]?.id);
	});

	it("refuses a second run on the same server while one is going", async () => {
		let open = () => {};
		host.gate = new Promise<void>((resolve) => {
			open = resolve;
		});
		await startCleanup(input, user);
		await expect(startCleanup(input, user)).rejects.toBeInstanceOf(
			CleanupBusyError,
		);
		await expect(startCleanup(input, user)).rejects.toThrow(
			"already running on this server",
		);
		expect(store.jobs).toHaveLength(1);
		open();
		await settled();
		await expect(startCleanup(input, user)).resolves.toMatchObject({
			approvalId: null,
		});
		await settled();
	});

	it("puts a failing step's error on that step and still finishes", async () => {
		host.imagesError = "ssh: connection reset by peer";
		await startCleanup(input, user);
		await settled();
		const view = await currentCleanup("org-1", null);
		const images = view?.progress.steps.find(
			(step) => step.category === "images",
		);
		expect(images).toMatchObject({
			status: "failed",
			message: "ssh: connection reset by peer",
		});
		// Build cache freed space, so the run as a whole counts as done.
		expect(view?.status).toBe("succeeded");
		expect(
			view?.progress.steps.filter((step) => step.status === "failed"),
		).toHaveLength(1);
	});

	it("fails the job with the real reason when it can't start", async () => {
		host.measureFails = true;
		await startCleanup(input, user);
		await settled();
		const view = await currentCleanup("org-1", null);
		expect(view?.status).toBe("failed");
		expect(view?.error).toBe("Could not read the disk usage");
		expect(view?.progress.error).toBe("Could not read the disk usage");
		expect(
			view?.progress.steps.every((step) => step.status === "skipped"),
		).toBe(true);
	});

	it("treats a run left over from a restart as interrupted, not running", async () => {
		store.jobs.push({
			id: "stale-1",
			type: "servers.cleanup",
			status: "running",
			createdAt: new Date(),
			startedAt: new Date(),
			finishedAt: null,
			error: null,
			result: {
				finished: false,
				threshold: 85,
				diskBefore: 92,
				diskNow: 90,
				freedBytes: 0,
				steps: [
					{ category: "buildCache", status: "done", freedBytes: 0 },
					{ category: "images", status: "running", freedBytes: 0 },
					{ category: "logs", status: "waiting", freedBytes: 0 },
				],
			},
		});
		const view = await currentCleanup("org-1", null);
		expect(view?.status).toBe("interrupted");
		expect(view?.progress.steps.map((step) => step.status)).toEqual([
			"done",
			"failed",
			"skipped",
		]);
		// No spinner left behind, and a new run may start.
		await expect(startCleanup(input, user)).resolves.toBeTruthy();
		await settled();
	});

	it("reads a result saved before steps were tracked", async () => {
		store.jobs.push({
			id: "legacy-1",
			type: "servers.cleanup",
			status: "succeeded",
			createdAt: new Date(),
			startedAt: new Date(),
			finishedAt: new Date(),
			error: null,
			result: { id: "run-1", status: "done", freedBytes: 5, diskAfter: 70 },
		});
		const view = await currentCleanup("org-1", null);
		expect(view?.status).toBe("succeeded");
		expect(view?.progress.finished).toBe(true);
		expect(
			view?.progress.steps.every((step) => step.status === "skipped"),
		).toBe(true);
	});

	it("lets only one of two requests at the same moment start a run", async () => {
		let open = () => {};
		host.gate = new Promise<void>((resolve) => {
			open = resolve;
		});
		const results = await Promise.allSettled([
			startCleanup(input, user),
			startCleanup(input, user),
		]);
		expect(results.map((result) => result.status).sort()).toEqual([
			"fulfilled",
			"rejected",
		]);
		expect(store.jobs).toHaveLength(1);
		open();
		await settled();
	});

	it("stops a cancelled run between steps and records it as cancelled", async () => {
		let open = () => {};
		host.gate = new Promise<void>((resolve) => {
			open = resolve;
		});
		const started = await startCleanup(input, user);
		await vi.waitFor(async () => {
			const view = await currentCleanup("org-1", null);
			expect(view?.progress.steps[0]?.status).toBe("running");
		});
		expect(cancelInProcess(started.jobId as string)).toBe(true);
		open();
		await settled();
		const view = await currentCleanup("org-1", null);
		expect(view?.status).toBe("cancelled");
		expect(view?.progress.steps[0]?.status).toBe("done");
		expect(view?.progress.steps.at(-1)?.status).toBe("skipped");
		expect(view?.progress.error).toBe("Stopped: Cancelled");
	});

	it("sends an agent's request through the job engine for approval", async () => {
		await startCleanup(input, { type: "agent", id: "agent-1" });
		expect(enqueued).toEqual([{ type: "servers.cleanup", input }]);
		expect(store.jobs).toHaveLength(0);
	});
});
