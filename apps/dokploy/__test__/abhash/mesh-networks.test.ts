import { db } from "@dokploy/server/db";
import type { PathCandidate } from "@dokploy/server/services/abhash/ssh/paths";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The organization's networks and the server's memberships, as the mocked
 * service hands them out. Two networks: NetBird preferred, Tailscale too.
 */
const world = vi.hoisted(() => ({
	multiNetwork: true,
	publicFallback: false,
	connectVia: "mesh" as "mesh" | "public",
	memberships: [] as unknown[],
	candidates: [] as unknown[],
}));

const netbird = {
	id: "nb",
	organizationId: "o1",
	name: "NetBird",
	kind: "netbird" as const,
	active: true,
	preferred: true,
	settings: {
		groupPrefix: "dokploy",
		manageDns: false,
		sshPort: 22,
		swarmOverMesh: false,
	},
};
const tailscale = {
	...netbird,
	id: "ts",
	name: "Tailscale",
	kind: "tailscale" as const,
	preferred: false,
};
const headscale = {
	...netbird,
	id: "hs",
	name: "Headscale",
	kind: "headscale" as const,
	preferred: false,
};
const member = (
	provider: typeof netbird | typeof tailscale | typeof headscale,
	meshIp: string,
) => ({
	serverId: "s1",
	providerId: provider.id,
	meshIp,
	peerId: `peer-${provider.id}`,
	provider,
});
const path = (
	address: string,
	provider?: { id: string; name: string; kind: string },
): PathCandidate =>
	({
		address,
		network: provider?.name ?? null,
		providerId: provider?.id ?? null,
		kind: provider?.kind ?? null,
	}) as PathCandidate;

const clients = vi.hoisted(() => ({
	built: [] as string[],
	joined: [] as string[],
	left: [] as string[],
}));

vi.mock("@dokploy/server/services/abhash/mesh/service", async (original) => {
	const real =
		await original<
			typeof import("@dokploy/server/services/abhash/mesh/service")
		>();
	const actives = () =>
		[netbird, tailscale, headscale].filter((row) => row.active);
	return {
		...real,
		meshOrgSettings: vi.fn(async () => ({
			multiNetwork: world.multiNetwork,
			publicFallback: world.publicFallback,
		})),
		serverMemberships: vi.fn(async () => world.memberships),
		serverMesh: vi.fn(async (_serverId: string, providerId: string) =>
			(world.memberships as { providerId: string }[]).find(
				(row) => row.providerId === providerId,
			),
		),
		activeProviders: vi.fn(async () => actives()),
		activeProvider: vi.fn(async () => actives()[0]),
		clientFor: vi.fn(async (row: { id: string; kind: string }) => {
			clients.built.push(row.id);
			return {
				ensurePolicy: async () => ({ create: [], keep: [], remove: [] }),
				createEnrollmentKey: async () => ({ key: "fake-enrollment-key" }),
				joinCommand: () => `join ${row.id}`,
				leaveCommand: () => `leave ${row.id}`,
				removePeer: async () => {},
			};
		}),
		syncOneNetwork: vi.fn(async () => ({ matched: 1, peers: 1 })),
		syncPeers: vi.fn(async () => ({ matched: 1, peers: 1 })),
	};
});

vi.mock("@dokploy/server/services/abhash/ssh/address", () => ({
	connectCandidates: vi.fn(async () => world.candidates),
}));

vi.mock("@dokploy/server/services/abhash/ssh/pool", () => ({
	execPooled: vi.fn(async (_serverId: string, command: string) => {
		if (command.startsWith("join ")) clients.joined.push(command.slice(5));
		if (command.startsWith("leave ")) clients.left.push(command.slice(6));
		return {
			stdout: command.includes("status")
				? JSON.stringify({ netbirdIp: "10.88.0.5/16" })
				: "ok",
			stderr: "",
			exitCode: 0,
		};
	}),
	closeConnection: vi.fn(),
	probeAddress: vi.fn(),
}));

const { checkLeave } = await import(
	"@dokploy/server/services/abhash/mesh/membership"
);
const { meshJoinJob, meshLeaveJob } = await import(
	"@dokploy/server/services/abhash/mesh/jobs"
);
const service = await import("@dokploy/server/services/abhash/mesh/service");

const dialect = new PgDialect();
const params = (where: unknown) =>
	dialect.sqlToQuery(where as SQL).params as unknown[];

/** Every write to the database, with the values bound in its WHERE. */
const writes: { op: string; params: unknown[]; values?: unknown }[] = [];
const mockDb = () => {
	writes.length = 0;
	// The mocked db hands every table the same findFirst: one row answers
	// both the server and its meta row.
	vi.mocked(db.query.server.findFirst).mockImplementation((async () => ({
		ipAddress: "203.0.113.5",
		organizationId: "o1",
		name: "web-1",
		connectVia: world.connectVia,
	})) as never);
	vi.mocked(db.delete).mockImplementation((() => ({
		where: async (where: unknown) => {
			writes.push({ op: "delete", params: params(where) });
		},
	})) as never);
	vi.mocked(db.update).mockImplementation((() => ({
		set: (values: unknown) => ({
			where: async (where: unknown) => {
				writes.push({ op: "update", params: params(where), values });
			},
		}),
	})) as never);
	vi.mocked(db.insert).mockImplementation((() => ({
		values: (values: unknown) => ({
			onConflictDoUpdate: async () => {
				writes.push({ op: "insert", params: [], values });
			},
			onConflictDoNothing: async () => {
				writes.push({ op: "insert", params: [], values });
			},
		}),
	})) as never);
};

const probe = vi.fn();

beforeEach(() => {
	world.multiNetwork = true;
	world.publicFallback = false;
	world.connectVia = "mesh";
	world.memberships = [
		member(netbird, "10.88.0.5"),
		member(tailscale, "100.90.0.5"),
	];
	world.candidates = [
		path("10.88.0.5", netbird),
		path("100.90.0.5", tailscale),
	];
	clients.built.length = 0;
	clients.joined.length = 0;
	clients.left.length = 0;
	probe.mockReset();
	mockDb();
});

const leaveInput = (providerId: string) => ({
	organizationId: "o1",
	serverId: "s1",
	providerId,
});

describe("leaving a network never cuts Dokploy off", () => {
	it("is unchanged with the switch off", async () => {
		world.multiNetwork = false;
		world.memberships = [member(netbird, "10.88.0.5")];
		expect(await checkLeave(leaveInput("nb"), probe)).toEqual({
			allowed: true,
			needsConfirm: false,
			reason: null,
		});
		expect(probe).not.toHaveBeenCalled();
	});

	it("leaves a network Dokploy isn't using without asking", async () => {
		const check = await checkLeave(leaveInput("ts"), probe);
		expect(check).toMatchObject({ allowed: true, needsConfirm: false });
		expect(probe).not.toHaveBeenCalled();
	});

	it("asks to confirm leaving the network Dokploy uses, once another path answers", async () => {
		probe.mockResolvedValue({ ok: true });
		const check = await checkLeave(leaveInput("nb"), probe);
		expect(check).toMatchObject({ allowed: true, needsConfirm: true });
		expect(check.reason).toMatch(/over NetBird right now.*over Tailscale/);
		// The probe went to the path that stays, never the one being left.
		expect(probe).toHaveBeenCalledWith("s1", "100.90.0.5");
		expect(probe).not.toHaveBeenCalledWith("s1", "10.88.0.5");
	});

	it("refuses when Dokploy's only working path is the one being left", async () => {
		probe.mockResolvedValue({ ok: false, reason: "ETIMEDOUT" });
		const check = await checkLeave(leaveInput("nb"), probe);
		expect(check.allowed).toBe(false);
		expect(check.reason).toMatch(/no other path answers.*cut it off/);
	});

	it("leaving the last network moves Dokploy to the public address only if it answers there", async () => {
		// The leave job switches such a server to its public address, as it
		// always did, so that is the path that has to work.
		world.memberships = [member(netbird, "10.88.0.5")];
		world.candidates = [path("10.88.0.5", netbird)];
		probe.mockResolvedValue({ ok: false, reason: "ECONNREFUSED" });
		const refused = await checkLeave(leaveInput("nb"), probe);
		expect(refused.allowed).toBe(false);
		expect(refused.reason).toMatch(
			/the public address 203\.0\.113\.5: ECONNREFUSED/,
		);
		expect(probe).toHaveBeenCalledWith("s1", "203.0.113.5");

		probe.mockResolvedValue({ ok: true });
		expect(await checkLeave(leaveInput("nb"), probe)).toMatchObject({
			allowed: true,
			needsConfirm: true,
		});
	});

	it("refuses to log out a Tailscale client another network still uses", async () => {
		world.memberships = [
			member(tailscale, "100.90.0.5"),
			member(headscale, "100.90.0.5"),
		];
		const check = await checkLeave(leaveInput("hs"), probe);
		expect(check.allowed).toBe(false);
		expect(check.reason).toMatch(/share the Tailscale client/);
	});

	it("refuses a network the server isn't in", async () => {
		world.memberships = [member(netbird, "10.88.0.5")];
		expect((await checkLeave(leaveInput("ts"), probe)).allowed).toBe(false);
	});
});

const job = {
	log: vi.fn(),
	redact: vi.fn(),
	progress: vi.fn(),
	signal: new AbortController().signal,
};

describe("join and leave act on one network only", () => {
	it("leaving Tailscale stops only the Tailscale client and forgets only that membership", async () => {
		await meshLeaveJob.run({
			...job,
			input: { ...leaveInput("ts"), confirm: false },
		} as never);
		expect(clients.built).toEqual(["ts"]);
		expect(clients.left).toEqual(["ts"]);
		const deletes = writes.filter((entry) => entry.op === "delete");
		expect(deletes.length).toBeGreaterThan(0);
		for (const entry of deletes) expect(entry.params).toEqual(["s1", "ts"]);
		// NetBird stays: nothing touched it, and the route wasn't changed.
		expect(writes.some((entry) => entry.params.includes("nb"))).toBe(false);
		expect(writes.some((entry) => entry.op === "update")).toBe(false);
	});

	it("the job refuses to leave Dokploy's own path without a confirmation", async () => {
		const { probeAddress } = await import(
			"@dokploy/server/services/abhash/ssh/pool"
		);
		vi.mocked(probeAddress).mockResolvedValue({ ok: true });
		await expect(
			meshLeaveJob.run({
				...job,
				input: { ...leaveInput("nb"), confirm: false },
			} as never),
		).rejects.toThrow(/Confirm to leave anyway/);
		expect(clients.left).toEqual([]);
		expect(writes).toEqual([]);

		await meshLeaveJob.run({
			...job,
			input: { ...leaveInput("nb"), confirm: true },
		} as never);
		expect(clients.left).toEqual(["nb"]);
	});

	it("the job refuses outright when nothing else answers", async () => {
		const { probeAddress } = await import(
			"@dokploy/server/services/abhash/ssh/pool"
		);
		vi.mocked(probeAddress).mockResolvedValue({
			ok: false,
			reason: "ECONNREFUSED",
		});
		await expect(
			meshLeaveJob.run({
				...job,
				input: { ...leaveInput("nb"), confirm: true },
			} as never),
		).rejects.toThrow(/cut it off/);
		expect(clients.left).toEqual([]);
		expect(writes).toEqual([]);
	});

	it("joining NetBird enrolls only NetBird and syncs only NetBird", async () => {
		world.memberships = [member(tailscale, "100.90.0.5")];
		await meshJoinJob.run({
			...job,
			input: {
				organizationId: "o1",
				serverId: "s1",
				providerId: "nb",
				useForSsh: true,
			},
		} as never);
		expect(clients.built).toEqual(["nb"]);
		expect(clients.joined).toEqual(["nb"]);
		expect(clients.left).toEqual([]);
		expect(service.syncOneNetwork).toHaveBeenCalledWith(
			expect.objectContaining({ id: "nb" }),
		);
		expect(service.syncPeers).not.toHaveBeenCalled();
		expect(writes.some((entry) => entry.op === "delete")).toBe(false);
		const inserted = writes.filter((entry) => entry.op === "insert");
		expect(
			inserted.map(
				(entry) => (entry.values as { providerId: string }).providerId,
			),
		).toEqual(["nb"]);
	});

	it("a second network that shares the Tailscale client is refused", async () => {
		world.memberships = [member(tailscale, "100.90.0.5")];
		await expect(
			meshJoinJob.run({
				...job,
				input: {
					organizationId: "o1",
					serverId: "s1",
					providerId: "hs",
					useForSsh: true,
				},
			} as never),
		).rejects.toThrow(/same client/);
		expect(clients.joined).toEqual([]);
	});
});
