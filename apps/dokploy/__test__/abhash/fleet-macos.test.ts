import {
	FLEET_PROBE,
	fleetRowFromProbe,
	type RawProbe,
} from "@dokploy/server/services/fleet";
import { describe, expect, it } from "vitest";

const base = {
	serverId: "mac-1",
	name: "mac-mini",
	ipAddress: "10.0.0.5",
	serverType: "build" as const,
};

const linux: RawProbe = {
	os: "Linux",
	osVersion: "",
	arch: "x86_64",
	dockerVersion: "29.10.2",
	swarmState: "active",
	swarmRole: "manager",
	traefikVersion: "3.8.2",
	containersRunning: "27",
	containersTotal: "32",
	diskUsedPercent: "67",
	memUsedPercent: "21",
	memoryTotalMb: "32090",
	diskTotalMb: "395700",
	cores: "8",
	load1: "0.43",
	uptime: "3 days, 10 hours, 38 minutes",
	kernel: "7.0.0-48-generic",
	runnerInstalled: "",
	runnerJobs: "",
};

const mac: RawProbe = {
	os: "Darwin",
	osVersion: "26.1",
	arch: "arm64",
	dockerVersion: "",
	swarmState: "",
	swarmRole: "",
	traefikVersion: "",
	containersRunning: "",
	containersTotal: "",
	diskUsedPercent: "47",
	memUsedPercent: "50",
	memoryTotalMb: "16384",
	diskTotalMb: "471482",
	cores: "10",
	load1: "2.50",
	uptime: "1 day, 2 hours, 3 minutes",
	kernel: "25.1.0",
	runnerInstalled: "true",
	runnerJobs: "1",
};

describe("fleetRowFromProbe", () => {
	it("treats a Mac without Docker as a reachable runner host", () => {
		const row = fleetRowFromProbe(base, mac);
		expect(row.reachable).toBe(true);
		expect(row.error).toBeUndefined();
		expect(row.noDocker).toBe(true);
		expect(row.os).toBe("macos");
		expect(row.osVersion).toBe("26.1");
		expect(row.arch).toBe("arm64");
		expect(row.cpuCores).toBe(10);
		expect(row.memoryTotalMb).toBe(16384);
		expect(row.memUsedPercent).toBe(50);
		expect(row.diskUsedPercent).toBe(47);
		expect(row.diskTotalMb).toBe(471482);
		expect(row.loadPerCore).toBe(0.25);
		expect(row.uptime).toBe("1 day, 2 hours, 3 minutes");
		expect(row.kernel).toBe("25.1.0");
		expect(row.dockerVersion).toBeUndefined();
		expect(row.containersRunning).toBeUndefined();
		expect(row.macRunner).toEqual({ installed: true, jobs: 1 });
	});

	it("reports a Mac whose runner is missing", () => {
		const row = fleetRowFromProbe(base, {
			...mac,
			runnerInstalled: "false",
			runnerJobs: "0",
		});
		expect(row.reachable).toBe(true);
		expect(row.macRunner).toEqual({ installed: false, jobs: 0 });
	});

	it("keeps the Docker error for a Linux host where Docker is silent", () => {
		const row = fleetRowFromProbe(base, { ...linux, dockerVersion: "" });
		expect(row.reachable).toBe(false);
		expect(row.error).toBe("Docker didn't answer on this host.");
		expect(row.noDocker).toBeUndefined();
		expect(row.os).toBe("linux");
	});

	it("keeps the Docker error for an older probe without an os field", () => {
		const { os: _os, ...old } = linux;
		const row = fleetRowFromProbe(base, { ...old, dockerVersion: "" });
		expect(row.reachable).toBe(false);
		expect(row.error).toBe("Docker didn't answer on this host.");
	});

	it("maps a healthy Linux host as before", () => {
		const row = fleetRowFromProbe(base, linux);
		expect(row).toMatchObject({
			reachable: true,
			os: "linux",
			dockerVersion: "29.10.2",
			swarmState: "active",
			swarmRole: "manager",
			traefikVersion: "3.8.2",
			containersRunning: 27,
			containersTotal: 32,
			diskUsedPercent: 67,
			memUsedPercent: 21,
			cpuCores: 8,
			memoryTotalMb: 32090,
			diskTotalMb: 395700,
			loadPerCore: 0.05,
			uptime: "3 days, 10 hours, 38 minutes",
			kernel: "7.0.0-48-generic",
		});
		expect(row.error).toBeUndefined();
		expect(row.noDocker).toBeUndefined();
		expect(row.macRunner).toBeUndefined();
	});

	it("drops the swarm role when the node is not in a swarm", () => {
		const row = fleetRowFromProbe(base, {
			...linux,
			swarmState: "inactive",
			swarmRole: "worker",
		});
		expect(row.swarmRole).toBeUndefined();
	});
});

describe("FLEET_PROBE", () => {
	it("branches on uname and reports the runner on a Mac", () => {
		expect(FLEET_PROBE).toContain('if [ "$os" = Darwin ]; then');
		expect(FLEET_PROBE).toContain('"$home/.dokploy-ci/runner/run.sh"');
		expect(FLEET_PROBE).toContain('"$home/.dokploy-ci/jobs"');
		expect(FLEET_PROBE).toContain('case "${SUDO_USER:-}" in');
	});
});
