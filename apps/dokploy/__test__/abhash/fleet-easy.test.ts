import { chooseDatabaseServer } from "@dokploy/server/services/abhash/database-placement";
import { runEvacuation } from "@dokploy/server/services/abhash/fleet/evacuate";
import {
	buildSwarmJoinCommand,
	joinAddress,
	joinServerToSwarm,
	parseSwarmProbe,
	type SwarmRunner,
} from "@dokploy/server/services/abhash/fleet/swarm-join";
import { describe, expect, it } from "vitest";

const MANAGER_INFO = "10.0.0.2|cluster-a|true";

const fakeSwarm = (joiningProbe: string) => {
	const calls: { serverId: string | null; command: string }[] = [];
	const run: SwarmRunner = async (serverId, command) => {
		calls.push({ serverId, command });
		if (serverId === null && command.includes("NodeAddr")) return MANAGER_INFO;
		if (command.includes("LocalNodeState")) return joiningProbe;
		if (command.startsWith("docker swarm join-token")) return "SWMTKN-1-abc\n";
		if (command.includes("{{.Swarm.NodeID}}'")) return "node-7\n";
		if (command.startsWith("docker node inspect")) return "ready\n";
		return "";
	};
	return { run, calls };
};

const join = (
	run: SwarmRunner,
	over: Partial<Parameters<typeof joinServerToSwarm>[0]> = {},
) =>
	joinServerToSwarm(
		{
			managerServerId: null,
			serverId: "srv-db",
			serverName: "db-1",
			role: "worker",
			address: "100.64.0.2",
			leaveCurrentSwarm: false,
			dokployServices: 0,
			...over,
		},
		{ run, pollMs: 1, readyTimeoutMs: 50 },
	);

describe("swarm join command", () => {
	it("adds the swarm port only when the address has none", () => {
		expect(joinAddress("100.64.0.2")).toBe("100.64.0.2:2377");
		expect(joinAddress("10.0.0.2:2400")).toBe("10.0.0.2:2400");
		expect(joinAddress("fd00::2")).toBe("[fd00::2]:2377");
		expect(joinAddress("[fd00::2]:2377")).toBe("[fd00::2]:2377");
	});

	it("quotes the token and the address", () => {
		expect(buildSwarmJoinCommand("SWMTKN-1-abc", "10.0.0.2")).toBe(
			"docker swarm join --token SWMTKN-1-abc 10.0.0.2:2377",
		);
		expect(buildSwarmJoinCommand("a;rm -rf /", "10.0.0.2")).toContain(
			"'a;rm -rf /'",
		);
		expect(() => buildSwarmJoinCommand("t", "10.0.0.2;reboot")).toThrow(
			/not a host name/,
		);
	});

	it("reads docker info and the service count", () => {
		expect(parseSwarmProbe("active|true|1|cluster-b|node-1\n3\n")).toEqual({
			state: "active",
			isManager: true,
			nodes: 1,
			clusterId: "cluster-b",
			nodeId: "node-1",
			services: 3,
		});
	});
});

describe("joining a server to the cluster", () => {
	it("joins a server that is in no swarm, waits for Ready and labels it", async () => {
		const swarm = fakeSwarm("inactive|false|0||\n0\n");
		const result = await join(swarm.run);
		expect(result).toEqual({
			nodeId: "node-7",
			ready: true,
			labelled: true,
			leftSwarm: false,
		});
		const commands = swarm.calls.map((c) => c.command);
		expect(commands).toContain(
			"docker swarm join --token SWMTKN-1-abc 100.64.0.2:2377",
		);
		expect(commands).toContain(
			"docker node update --label-add dokploy.server=srv-db node-7",
		);
		expect(commands).not.toContain("docker swarm leave --force");
	});

	it("refuses a server already in a swarm and says how to fix it", async () => {
		const swarm = fakeSwarm("active|true|1|cluster-b|node-1\n0\n");
		await expect(join(swarm.run)).rejects.toThrow(
			/already in a swarm.*docker swarm leave --force/,
		);
		expect(
			swarm.calls.some((c) => c.command.startsWith("docker swarm join ")),
		).toBe(false);
	});

	it("refuses a server that is already a node of this cluster", async () => {
		const swarm = fakeSwarm("active|false|3|cluster-a|node-2\n0\n");
		await expect(join(swarm.run, { leaveCurrentSwarm: true })).rejects.toThrow(
			/already a node of this cluster/,
		);
	});

	it("leaves an empty swarm of one when asked, then joins", async () => {
		const swarm = fakeSwarm("active|true|1|cluster-b|node-1\n0\n");
		const result = await join(swarm.run, { leaveCurrentSwarm: true });
		expect(result.leftSwarm).toBe(true);
		const commands = swarm.calls.map((c) => c.command);
		expect(commands.indexOf("docker swarm leave --force")).toBeLessThan(
			commands.findIndex((c) => c.startsWith("docker swarm join ")),
		);
	});

	it("won't leave a swarm while Dokploy services still run there", async () => {
		const swarm = fakeSwarm("active|true|1|cluster-b|node-1\n2\n");
		await expect(
			join(swarm.run, { leaveCurrentSwarm: true, dokployServices: 2 }),
		).rejects.toThrow(/Move all services/);
		await expect(join(swarm.run, { leaveCurrentSwarm: true })).rejects.toThrow(
			/2 services Dokploy doesn't know about/,
		);
		expect(swarm.calls.map((c) => c.command)).not.toContain(
			"docker swarm leave --force",
		);
	});
});

describe("moving everything off a server", () => {
	const services = ["api", "web", "db"].map((name) => ({
		serviceType: "application" as const,
		serviceId: `id-${name}`,
		name,
		projectName: "shop",
	}));

	it("moves one service at a time and carries on past a failure", async () => {
		const order: string[] = [];
		let running = 0;
		const snapshots: string[][] = [];
		const summary = await runEvacuation(services, {
			move: async (service, log) => {
				running++;
				expect(running).toBe(1);
				order.push(service.name);
				await new Promise((resolve) => setTimeout(resolve, 5));
				running--;
				if (service.name === "web") {
					log("Copying volume web-data");
					throw new Error("Volume copy failed");
				}
			},
			onChange: (items) => {
				snapshots.push(items.map((item) => item.status));
			},
		});
		expect(order).toEqual(["api", "web", "db"]);
		expect(summary.moved).toBe(2);
		expect(summary.failed).toBe(1);
		expect(summary.items.map((item) => item.status)).toEqual([
			"done",
			"failed",
			"done",
		]);
		expect(summary.items[1]?.message).toBe("Volume copy failed");
		expect(snapshots[0]).toEqual(["waiting", "waiting", "waiting"]);
		expect(snapshots).toContainEqual(["done", "moving", "waiting"]);
	});

	it("stops starting new moves once cancelled", async () => {
		const controller = new AbortController();
		const summary = await runEvacuation(services, {
			signal: controller.signal,
			move: async () => controller.abort(),
		});
		expect(summary.items.map((item) => item.status)).toEqual([
			"done",
			"waiting",
			"waiting",
		]);
	});
});

describe("default server for new databases", () => {
	const dbServer = {
		serverId: "srv-db",
		organizationId: "org-1",
		serverStatus: "active",
		serverType: "deploy",
	};
	const base = {
		defaultServer: dbServer,
		organizationId: "org-1",
		accessible: new Set(["srv-db"]),
	};

	it("puts a database on the default server when the request names none", () => {
		expect(chooseDatabaseServer(undefined, base)).toBe("srv-db");
	});

	it("keeps an explicit choice, including the Dokploy server", () => {
		expect(chooseDatabaseServer("srv-other", base)).toBe("srv-other");
		expect(chooseDatabaseServer(null, base)).toBeNull();
	});

	it("ignores a default the person can't use", () => {
		expect(
			chooseDatabaseServer(undefined, { ...base, accessible: new Set() }),
		).toBeUndefined();
		expect(
			chooseDatabaseServer(undefined, {
				...base,
				defaultServer: { ...dbServer, serverStatus: "inactive" },
			}),
		).toBeUndefined();
		expect(
			chooseDatabaseServer(undefined, {
				...base,
				defaultServer: { ...dbServer, serverType: "build" },
			}),
		).toBeUndefined();
		expect(
			chooseDatabaseServer(undefined, { ...base, organizationId: "org-2" }),
		).toBeUndefined();
		expect(
			chooseDatabaseServer(undefined, { ...base, defaultServer: null }),
		).toBeUndefined();
	});
});
