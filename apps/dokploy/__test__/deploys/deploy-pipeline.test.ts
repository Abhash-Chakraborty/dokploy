import type { FreezeWindow } from "@dokploy/server/db/schema";
import {
	activeFreeze,
	freezeEndsAt,
	freezeWindowProblem,
} from "@dokploy/server/services/abhash/deploys/freeze";
import {
	type PromoteSide,
	pinnedImage,
	pinWithRepoDigest,
	promoteMatchScore,
	promoteRefusal,
	promoteTitle,
} from "@dokploy/server/services/abhash/deploys/promote-rules";
import { routeDeploy } from "@dokploy/server/services/abhash/deploys/route";
import { describe, expect, it } from "vitest";
import { InMemoryQueue } from "../../server/queues/in-memory-queue";
import {
	averageBuildMs,
	estimateStartMs,
	pickSuperseded,
	shouldStopRunning,
} from "../../server/queues/queue-rules";
import type { DeploymentJob } from "../../server/queues/queue-types";

const appJob = (applicationId: string, title = "deploy"): DeploymentJob => ({
	applicationId,
	titleLog: title,
	descriptionLog: "",
	type: "deploy",
	applicationType: "application",
});
const composeJob = (composeId: string): DeploymentJob => ({
	composeId,
	titleLog: "deploy",
	descriptionLog: "",
	type: "deploy",
	applicationType: "compose",
});
const previewJob = (applicationId: string, previewDeploymentId: string) =>
	({
		applicationId,
		previewDeploymentId,
		titleLog: "preview",
		descriptionLog: "",
		type: "deploy",
		applicationType: "application-preview",
	}) as DeploymentJob;

const deferred = () => {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, release: resolve };
};
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("newest push wins", () => {
	it("drops only waiting jobs of the same service", () => {
		const waiting = [
			{ data: appJob("a") },
			{ data: appJob("b") },
			{ data: composeJob("a") },
		];
		expect(pickSuperseded(waiting, appJob("a"))).toEqual([waiting[0]]);
		expect(pickSuperseded(waiting, composeJob("a"))).toEqual([waiting[2]]);
	});

	it("leaves preview deploys alone", () => {
		const waiting = [{ data: previewJob("a", "pr-1") }, { data: appJob("a") }];
		expect(pickSuperseded(waiting, previewJob("a", "pr-2"))).toEqual([]);
		expect(pickSuperseded(waiting, appJob("a"))).toEqual([waiting[1]]);
	});

	it("replaces a waiting deploy but never the one building", async () => {
		const queue = new InMemoryQueue({ resolveConcurrency: () => 1 });
		const started: string[] = [];
		const tasks: ReturnType<typeof deferred>[] = [];
		queue.process(async (job) => {
			started.push(job.data.titleLog);
			const d = deferred();
			tasks.push(d);
			await d.promise;
		});
		await queue.add(appJob("a", "first"));
		await flush();
		const second = await queue.add(appJob("a", "second"));
		expect(second.superseded).toEqual([]);
		const third = await queue.add(appJob("a", "third"));
		expect(third.superseded.map((job) => job.data.titleLog)).toEqual([
			"second",
		]);
		const other = await queue.add(appJob("b", "other"));
		expect(other.superseded).toEqual([]);
		tasks[0]?.release();
		await flush();
		await flush();
		expect(started).toContain("third");
		expect(started).not.toContain("second");
	});

	it("still builds different services side by side", async () => {
		const queue = new InMemoryQueue({ resolveConcurrency: () => 2 });
		const started: string[] = [];
		queue.process(async (job) => {
			started.push(job.data.titleLog);
			await deferred().promise;
		});
		await queue.add(appJob("a", "a"));
		await queue.add(appJob("b", "b"));
		await flush();
		expect(started.sort()).toEqual(["a", "b"]);
	});

	it("stops a running build only when the service asks for it", () => {
		const active = [{ data: appJob("a") }];
		expect(
			shouldStopRunning({
				incoming: appJob("a"),
				active,
				stopRunningBuild: true,
			}),
		).toBe(true);
		expect(
			shouldStopRunning({
				incoming: appJob("a"),
				active,
				stopRunningBuild: false,
			}),
		).toBe(false);
		expect(
			shouldStopRunning({
				incoming: appJob("b"),
				active,
				stopRunningBuild: true,
			}),
		).toBe(false);
	});
});

describe("queue position and estimate", () => {
	const row = (startedAt: string, finishedAt: string, status = "done") => ({
		status,
		startedAt,
		finishedAt,
	});

	it("averages recent finished builds and skips failures", () => {
		expect(
			averageBuildMs([
				row("2026-12-01T10:00:00Z", "2026-12-01T10:02:00Z"),
				row("2026-12-01T09:00:00Z", "2026-12-01T09:04:00Z"),
				row("2026-12-01T08:00:00Z", "2026-12-01T08:30:00Z", "error"),
			]),
		).toBe(180_000);
		expect(averageBuildMs([])).toBeNull();
	});

	it("starts at once when a slot is free", () => {
		expect(
			estimateStartMs({
				position: 1,
				activeElapsedMs: [],
				concurrency: 1,
				averageMs: 60_000,
			}),
		).toBe(0);
	});

	it("waits for the soonest running build, then whole rounds", () => {
		const base = {
			activeElapsedMs: [30_000],
			concurrency: 1,
			averageMs: 120_000,
		};
		expect(estimateStartMs({ ...base, position: 1 })).toBe(90_000);
		expect(estimateStartMs({ ...base, position: 3 })).toBe(330_000);
		expect(
			estimateStartMs({
				...base,
				position: 3,
				concurrency: 2,
				activeElapsedMs: [30_000, 60_000],
			}),
		).toBe(180_000);
	});

	it("gives no estimate without history", () => {
		expect(
			estimateStartMs({
				position: 2,
				activeElapsedMs: [],
				concurrency: 1,
				averageMs: null,
			}),
		).toBeNull();
	});
});

const weekend = (timeZone: string): FreezeWindow => ({
	id: "w",
	kind: "weekly",
	startDay: 5,
	startTime: "18:00",
	endDay: 1,
	endTime: "09:00",
	timeZone,
	reason: "Weekend",
});

describe("freeze windows", () => {
	it("covers Friday evening to Monday morning across the week wrap", () => {
		const w = weekend("UTC");
		// 2026-12-11 is a Friday.
		expect(freezeEndsAt(w, new Date("2026-12-11T17:59:00Z"))).toBeNull();
		expect(
			freezeEndsAt(w, new Date("2026-12-11T18:00:00Z"))?.toISOString(),
		).toBe("2026-12-14T09:00:00.000Z");
		expect(freezeEndsAt(w, new Date("2026-12-13T23:00:00Z"))).not.toBeNull();
		expect(freezeEndsAt(w, new Date("2026-12-14T08:59:00Z"))).not.toBeNull();
		expect(freezeEndsAt(w, new Date("2026-12-14T09:00:00Z"))).toBeNull();
		expect(freezeEndsAt(w, new Date("2026-12-16T12:00:00Z"))).toBeNull();
	});

	it("reads the clock in the window's time zone", () => {
		// 17:30 UTC on Friday is 18:30 in Berlin and 12:30 in New York.
		const at = new Date("2026-12-11T17:30:00Z");
		expect(freezeEndsAt(weekend("Europe/Berlin"), at)?.toISOString()).toBe(
			"2026-12-14T08:00:00.000Z",
		);
		expect(freezeEndsAt(weekend("America/New_York"), at)).toBeNull();
		// Monday 13:30 UTC is 08:30 in New York, still frozen there.
		expect(
			freezeEndsAt(
				weekend("America/New_York"),
				new Date("2026-12-14T13:30:00Z"),
			),
		).not.toBeNull();
	});

	it("handles one-off windows and picks the longest active one", () => {
		const once: FreezeWindow = {
			id: "o",
			kind: "once",
			startsAt: "2026-12-11T00:00:00Z",
			endsAt: "2026-12-20T00:00:00Z",
			reason: "Launch",
		};
		const at = new Date("2026-12-12T10:00:00Z");
		expect(activeFreeze([weekend("UTC"), once], at)?.window.id).toBe("o");
		expect(activeFreeze([once], new Date("2026-12-21T00:00:00Z"))).toBeNull();
	});

	it("rejects windows that can't be evaluated", () => {
		expect(freezeWindowProblem({ ...weekend("Mars/Base"), id: "x" })).toBe(
			"Unknown time zone",
		);
		expect(
			freezeWindowProblem({
				...weekend("UTC"),
				startTime: "25:00",
			} as FreezeWindow),
		).not.toBeNull();
		expect(
			freezeWindowProblem({
				id: "o",
				kind: "once",
				startsAt: "2026-12-12T00:00:00Z",
				endsAt: "2026-12-11T00:00:00Z",
				reason: "",
			}),
		).toBe("The end must come after the start");
		expect(activeFreeze([{ ...weekend("Mars/Base") }])).toBeNull();
	});
});

describe("deploy routing", () => {
	const freeze = {
		window: weekend("UTC"),
		endsAt: new Date("2026-12-14T09:00:00Z"),
	};
	const member = {
		kind: "person" as const,
		userId: "u",
		email: "m@example.com",
		role: "member",
	};
	const admin = { ...member, role: "admin" };
	const push = { kind: "automatic" as const };

	it("refuses people and holds pushes during a freeze", () => {
		expect(
			routeDeploy({ freeze, requireApproval: false, requester: admin }).action,
		).toBe("refuse");
		expect(
			routeDeploy({ freeze, requireApproval: false, requester: push }),
		).toEqual({ action: "hold", reason: "Weekend" });
	});

	it("lets an override through a freeze", () => {
		expect(
			routeDeploy({
				freeze,
				requireApproval: true,
				requester: admin,
				pass: "override",
			}).action,
		).toBe("run");
	});

	it("sends members and pushes for approval, and lets approvers deploy", () => {
		const base = { freeze: null, requireApproval: true };
		expect(routeDeploy({ ...base, requester: member }).action).toBe("approval");
		expect(routeDeploy({ ...base, requester: push }).action).toBe("approval");
		expect(routeDeploy({ ...base, requester: admin }).action).toBe("run");
		expect(
			routeDeploy({ ...base, requester: { ...member, role: "owner" } }).action,
		).toBe("run");
		expect(
			routeDeploy({ ...base, requester: member, pass: "approved" }).action,
		).toBe("run");
		expect(
			routeDeploy({ freeze: null, requireApproval: false, requester: member })
				.action,
		).toBe("run");
	});

	it("holds an approved deploy that lands in a freeze", () => {
		expect(
			routeDeploy({
				freeze,
				requireApproval: true,
				requester: member,
				pass: "approved",
			}).action,
		).toBe("hold");
	});
});

describe("promote", () => {
	const side = (over: Partial<PromoteSide>): PromoteSide => ({
		applicationId: "staging-api",
		organizationId: "org",
		name: "api",
		appName: "api-abc",
		environmentName: "staging",
		projectName: "shop",
		repository: "acme/api",
		...over,
	});
	const source = side({});
	const target = side({
		applicationId: "prod-api",
		environmentName: "production",
	});
	const image =
		"registry.example.com/acme/api-abc:latest@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

	it("pins the image by digest", () => {
		expect(pinnedImage(image)?.ref).toBe(
			"registry.example.com/acme/api-abc@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		);
		expect(pinnedImage("localhost:5000/api@sha256:aa")?.repo).toBe(
			"localhost:5000/api",
		);
		expect(pinnedImage("api-abc:latest")).toBeNull();
	});

	it("allows a registry image with a digest", () => {
		expect(
			promoteRefusal({ source, target, runningImage: image, inRegistry: true }),
		).toBeNull();
	});

	it("refuses with a reason", () => {
		const base = { source, target, runningImage: image, inRegistry: true };
		expect(promoteRefusal({ ...base, target: null })).toMatch(
			/Pick an application/,
		);
		expect(promoteRefusal({ ...base, target: source })).toMatch(
			/another application/,
		);
		expect(
			promoteRefusal({
				...base,
				target: side({ applicationId: "x", organizationId: "other" }),
			}),
		).toMatch(/another organization/);
		expect(promoteRefusal({ ...base, runningImage: null })).toMatch(
			/isn't running/,
		);
		expect(
			promoteRefusal({
				...base,
				runningImage: "api-abc:latest",
				inRegistry: false,
			}),
		).toMatch(/only exists on its own server/);
		expect(
			promoteRefusal({
				...base,
				runningImage: "registry.example.com/acme/api-abc:latest",
			}),
		).toMatch(/no digest/);
	});

	it("ranks the same repo in another environment first", () => {
		const unrelated = side({
			applicationId: "web",
			name: "web",
			repository: "acme/web",
			environmentName: "production",
		});
		expect(promoteMatchScore(source, target)).toBeGreaterThan(
			promoteMatchScore(source, unrelated),
		);
		expect(promoteMatchScore(source, source)).toBe(-1);
	});

	it("records where the image came from", () => {
		expect(promoteTitle(source, "sha256:0123456789abcdef")).toBe(
			"Promoted from staging/api @ sha256:0123456789ab",
		);
	});
});

describe("pinWithRepoDigest", () => {
	const digest = `sha256:${"a".repeat(64)}`;
	it("pins a Docker Hub image with the digest of its own repository", () => {
		expect(
			pinWithRepoDigest("hashicorp/http-echo:1.0", [
				`other/thing@sha256:${"b".repeat(64)}`,
				`hashicorp/http-echo@${digest}`,
			]),
		).toBe(`hashicorp/http-echo:1.0@${digest}`);
	});
	it("matches official images written with or without docker.io/library", () => {
		expect(
			pinWithRepoDigest("nginx:1.27", [`docker.io/library/nginx@${digest}`]),
		).toBe(`nginx:1.27@${digest}`);
	});
	it("keeps registry ports apart from tags", () => {
		expect(
			pinWithRepoDigest("localhost:5000/app:latest", [
				`localhost:5000/app@${digest}`,
			]),
		).toBe(`localhost:5000/app:latest@${digest}`);
	});
	it("returns null for a locally built image with no digest", () => {
		expect(pinWithRepoDigest("app-x:latest", [])).toBeNull();
	});
});
