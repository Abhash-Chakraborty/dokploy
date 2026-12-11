import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ schedule: {} as Record<string, unknown> }));
const send = vi.hoisted(() => vi.fn());
const execAsync = vi.hoisted(() => vi.fn());
const execAsyncRemote = vi.hoisted(() => vi.fn());

vi.mock("@dokploy/server/services/schedule", () => ({
	assertScheduleTarget: vi.fn(),
	findScheduleById: vi.fn(() => Promise.resolve(state.schedule)),
}));
vi.mock("@dokploy/server/services/deployment", () => ({
	createDeploymentSchedule: vi.fn(() =>
		Promise.resolve({
			deploymentId: "dep-1",
			logPath: path.join(os.tmpdir(), "schedule-failure-test.log"),
		}),
	),
	updateDeployment: vi.fn(),
	updateDeploymentStatus: vi.fn(),
}));
vi.mock("@dokploy/server/services/admin", () => ({
	getDokployUrl: vi.fn(() => Promise.resolve("https://dokploy.example.com")),
}));
vi.mock("@dokploy/server/utils/docker/utils", () => ({
	getServiceContainer: vi.fn(() => Promise.resolve(null)),
	getComposeContainer: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@dokploy/server/utils/process/execAsync", () => ({
	execAsync,
	execAsyncRemote,
}));
vi.mock("@dokploy/server/utils/notifications/schedule-failure", () => ({
	sendScheduleFailureNotifications: send,
}));

const { runCommand } = await import("@dokploy/server/utils/schedules/utils");

beforeEach(() => {
	vi.clearAllMocks();
	execAsync.mockResolvedValue({
		stdout: "starting\nDB_PASSWORD=hunter2\nexit 1\n",
		stderr: "",
	});
});

describe("schedule failure alerts", () => {
	it("alerts the project's channels with the redacted log tail", async () => {
		state.schedule = {
			scheduleId: "s1",
			name: "Nightly report",
			scheduleType: "application",
			command: "false",
			shellType: "bash",
			application: {
				applicationId: "app-1",
				appName: "web-abc",
				name: "Web",
				serverId: null,
				environment: {
					environmentId: "env-1",
					projectId: "p1",
					project: { projectId: "p1", name: "Shop", organizationId: "org-1" },
				},
			},
		};

		const result = await runCommand("s1");

		expect(result.status).toBe("error");
		expect(send).toHaveBeenCalledTimes(1);
		const [call] = send.mock.calls[0] ?? [];
		expect(call).toMatchObject({
			scheduleName: "Nightly report",
			serviceName: "Web",
			projectName: "Shop",
			organizationId: "org-1",
			projectId: "p1",
			scheduleLink:
				"https://dokploy.example.com/dashboard/project/p1/environment/env-1/services/application/app-1?tab=schedules",
		});
		expect(call.output).toContain("exit 1");
		expect(call.output).not.toContain("hunter2");
	});

	it("sends server schedules without a project", async () => {
		execAsyncRemote.mockImplementation((_serverId: string, command: string) =>
			command.startsWith("tail")
				? Promise.resolve({ stdout: "disk full\n", stderr: "" })
				: Promise.reject(new Error("exit 1")),
		);
		state.schedule = {
			scheduleId: "s2",
			name: "Prune",
			scheduleType: "server",
			appName: "schedule-xyz",
			serverId: "srv-1",
			server: { serverId: "srv-1", name: "edge-1", organizationId: "org-2" },
		};

		await runCommand("s2");

		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({
				serviceName: "edge-1",
				projectId: null,
				projectName: null,
				organizationId: "org-2",
				output: "disk full",
				scheduleLink:
					"https://dokploy.example.com/dashboard/schedules?serverId=srv-1",
			}),
		);
	});
});
