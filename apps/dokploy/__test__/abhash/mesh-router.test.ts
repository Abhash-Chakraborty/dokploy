import { db } from "@dokploy/server/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	enqueue: vi.fn(),
	checkLeave: vi.fn(),
	syncOneNetwork: vi.fn(),
	syncPeers: vi.fn(),
}));

const provider = (id: string, kind: string, preferred: boolean) => ({
	id,
	organizationId: "org-1",
	name: id === "nb" ? "NetBird" : "Tailscale",
	kind,
	active: true,
	preferred,
	baseUrl: "https://example.com",
	tokenRef: "${{secret.FAKE_TOKEN}}",
	settings: {
		groupPrefix: "dokploy",
		manageDns: false,
		sshPort: 22,
		swarmOverMesh: false,
	},
});
const actives = [
	provider("nb", "netbird", true),
	provider("ts", "tailscale", false),
];

vi.mock("@dokploy/server/services/abhash/mesh", async (original) => ({
	...(await original<typeof import("@dokploy/server/services/abhash/mesh")>()),
	activeProviders: vi.fn(async () => actives),
	findProvider: vi.fn(async (_org: string, id: string) => {
		const row = actives.find((entry) => entry.id === id);
		if (!row) throw new Error("Mesh provider not found");
		return row;
	}),
	checkLeave: mocks.checkLeave,
	syncOneNetwork: mocks.syncOneNetwork,
	syncPeers: mocks.syncPeers,
}));

vi.mock("@dokploy/server/services/abhash/agents", () => ({
	enqueueJobForActor: mocks.enqueue,
}));

vi.mock("@dokploy/server/services/abhash/edge", () => ({
	getEdgeServerIds: vi.fn(async () => []),
	syncEdgeForServer: vi.fn(),
}));

vi.mock("@/server/api/utils/audit", () => ({
	audit: vi.fn(async () => undefined),
}));

const { abhashMeshRouter } = await import("@/server/api/routers/abhash/mesh");

const callerFor = (role: string) =>
	abhashMeshRouter.createCaller({
		session: { activeOrganizationId: "org-1" },
		user: { id: "user-1", email: "admin@example.com", role },
	} as Parameters<typeof abhashMeshRouter.createCaller>[0]);
const caller = callerFor("admin");

beforeEach(() => {
	vi.clearAllMocks();
	mocks.enqueue.mockResolvedValue({ job: { id: "job-1" }, approval: null });
	// The server belongs to the organization.
	vi.mocked(db.query.server.findFirst).mockResolvedValue({
		serverId: "s1",
		name: "web-1",
	} as never);
});

describe("join", () => {
	it("always names the network in the job, the preferred one by default", async () => {
		await caller.join({ serverId: "s1" });
		expect(mocks.enqueue).toHaveBeenCalledWith(
			"mesh.join",
			expect.objectContaining({ serverId: "s1", providerId: "nb" }),
			expect.anything(),
		);
		await caller.join({ serverId: "s1", providerId: "ts" });
		expect(mocks.enqueue).toHaveBeenLastCalledWith(
			"mesh.join",
			expect.objectContaining({ providerId: "ts" }),
			expect.anything(),
		);
	});

	it("refuses a network that isn't active", async () => {
		await expect(
			caller.join({ serverId: "s1", providerId: "gone" }),
		).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
		expect(mocks.enqueue).not.toHaveBeenCalled();
	});

	it("refuses a server of another organization", async () => {
		vi.mocked(db.query.server.findFirst).mockResolvedValue(undefined as never);
		await expect(
			caller.join({ serverId: "elsewhere", providerId: "ts" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.enqueue).not.toHaveBeenCalled();
	});
});

describe("leave", () => {
	it("queues nothing when the guard refuses", async () => {
		mocks.checkLeave.mockResolvedValue({
			allowed: false,
			needsConfirm: false,
			reason: "Leaving would cut it off.",
		});
		await expect(
			caller.leave({ serverId: "s1", providerId: "nb", confirm: true }),
		).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			message: "Leaving would cut it off.",
		});
		expect(mocks.enqueue).not.toHaveBeenCalled();
	});

	it("needs a confirmation to leave Dokploy's current network", async () => {
		mocks.checkLeave.mockResolvedValue({
			allowed: true,
			needsConfirm: true,
			reason: "Dokploy connects over NetBird right now.",
		});
		await expect(
			caller.leave({ serverId: "s1", providerId: "nb" }),
		).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
		expect(mocks.enqueue).not.toHaveBeenCalled();

		await caller.leave({ serverId: "s1", providerId: "nb", confirm: true });
		expect(mocks.enqueue).toHaveBeenCalledWith(
			"mesh.leave",
			{
				organizationId: "org-1",
				serverId: "s1",
				providerId: "nb",
				confirm: true,
			},
			expect.anything(),
		);
	});

	it("checks and queues exactly the network asked for", async () => {
		mocks.checkLeave.mockResolvedValue({
			allowed: true,
			needsConfirm: false,
			reason: null,
		});
		await caller.leave({ serverId: "s1", providerId: "ts" });
		expect(mocks.checkLeave).toHaveBeenCalledWith({
			organizationId: "org-1",
			serverId: "s1",
			providerId: "ts",
		});
		expect(mocks.enqueue).toHaveBeenCalledWith(
			"mesh.leave",
			expect.objectContaining({ providerId: "ts", confirm: false }),
			expect.anything(),
		);
	});

	it("leaveCheck reports the guard's answer", async () => {
		mocks.checkLeave.mockResolvedValue({
			allowed: true,
			needsConfirm: true,
			reason: "x",
		});
		expect(
			await caller.leaveCheck({ serverId: "s1", providerId: "ts" }),
		).toEqual({ allowed: true, needsConfirm: true, reason: "x" });
	});
});

describe("sync", () => {
	it("syncs only the network named", async () => {
		mocks.syncOneNetwork.mockResolvedValue({ matched: 2, peers: 3 });
		expect(await caller.sync({ providerId: "ts" })).toEqual({
			matched: 2,
			peers: 3,
		});
		expect(mocks.syncOneNetwork).toHaveBeenCalledWith(
			expect.objectContaining({ id: "ts" }),
		);
		expect(mocks.syncPeers).not.toHaveBeenCalled();
	});

	it("syncs every active network without one, as before", async () => {
		mocks.syncPeers.mockResolvedValue({ matched: 1, peers: 1 });
		await caller.sync();
		expect(mocks.syncPeers).toHaveBeenCalledWith("org-1");
		expect(mocks.syncOneNetwork).not.toHaveBeenCalled();
	});
});

describe("permissions", () => {
	it("members can't join, leave or sync", async () => {
		const member = callerFor("member");
		await expect(
			member.join({ serverId: "s1", providerId: "ts" }),
		).rejects.toMatchObject({ code: "UNAUTHORIZED" });
		await expect(
			member.leave({ serverId: "s1", providerId: "ts", confirm: true }),
		).rejects.toMatchObject({ code: "UNAUTHORIZED" });
		await expect(member.sync({ providerId: "ts" })).rejects.toMatchObject({
			code: "UNAUTHORIZED",
		});
		expect(mocks.enqueue).not.toHaveBeenCalled();
	});
});

describe("saving a provider", () => {
	const save = (interfaceName: string) =>
		caller.save({
			kind: "netbird",
			name: "NetBird",
			baseUrl: "https://netbird.example.com",
			tokenRef: "${{secret.FAKE_TOKEN}}",
			settings: {
				groupPrefix: "dokploy",
				manageDns: false,
				sshPort: 22,
				swarmOverMesh: false,
				interfaceName,
			},
		});

	it("refuses an interface name that could reach a shell", async () => {
		for (const name of [
			"wt0; ufw disable",
			"$(reboot)",
			"wt0 -j ACCEPT",
			"a".repeat(16),
		]) {
			await expect(save(name), name).rejects.toMatchObject({
				code: "BAD_REQUEST",
			});
		}
	});
});
