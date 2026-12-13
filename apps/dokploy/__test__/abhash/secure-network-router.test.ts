import { db } from "@dokploy/server/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	clientFor: vi.fn(),
	renameDevice: vi.fn(),
	setPolicyRepo: vi.fn(),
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
	settings: { groupPrefix: "dokploy" },
});
const actives = [
	provider("nb", "netbird", true),
	provider("ts", "tailscale", false),
];

vi.mock("@dokploy/server/services/abhash/mesh", async (original) => ({
	...(await original<typeof import("@dokploy/server/services/abhash/mesh")>()),
	activeProvider: vi.fn(async () => actives[0]),
	activeProviders: vi.fn(async () => actives),
	clientFor: mocks.clientFor,
	setPolicyRepo: mocks.setPolicyRepo,
}));

vi.mock("@/server/api/utils/audit", () => ({
	audit: vi.fn(async () => undefined),
}));

const { abhashSecureNetworkRouter } = await import(
	"@/server/api/routers/abhash/secure-network"
);

const callerFor = (role: string) =>
	abhashSecureNetworkRouter.createCaller({
		session: { activeOrganizationId: "org-1" },
		user: { id: "user-1", email: "admin@example.com", role },
	} as Parameters<typeof abhashSecureNetworkRouter.createCaller>[0]);
const caller = callerFor("admin");

const link = {
	githubId: "gh-1",
	owner: "acme",
	repo: "network",
	branch: "main",
	path: "network/policy.hujson",
	pullRequests: true,
};

beforeEach(() => {
	vi.clearAllMocks();
	mocks.clientFor.mockImplementation(async (row: { id: string }) => ({
		network: row.id,
		renameDevice: mocks.renameDevice,
	}));
	vi.mocked(db.query.github.findFirst).mockResolvedValue({
		githubId: "gh-1",
		gitProvider: { organizationId: "org-1" },
	} as never);
});

describe("the Network page works on one network at a time", () => {
	it("uses the preferred network when none is named, as before", async () => {
		await caller.renameDevice({ id: "d1", name: "laptop" });
		expect(mocks.clientFor).toHaveBeenCalledTimes(1);
		expect(mocks.clientFor.mock.calls[0]?.[0]).toMatchObject({ id: "nb" });
		expect(mocks.renameDevice).toHaveBeenCalledWith("d1", "laptop");
	});

	it("uses the network named, and only that one", async () => {
		await caller.renameDevice({ id: "d1", name: "laptop", providerId: "ts" });
		expect(mocks.clientFor).toHaveBeenCalledTimes(1);
		expect(mocks.clientFor.mock.calls[0]?.[0]).toMatchObject({ id: "ts" });
	});

	it("refuses a network that isn't active instead of falling back", async () => {
		await expect(
			caller.renameDevice({ id: "d1", name: "laptop", providerId: "gone" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(mocks.clientFor).not.toHaveBeenCalled();
		expect(mocks.renameDevice).not.toHaveBeenCalled();
	});

	it("is for admins only", async () => {
		await expect(
			callerFor("member").renameDevice({
				id: "d1",
				name: "laptop",
				providerId: "ts",
			}),
		).rejects.toMatchObject({ code: "UNAUTHORIZED" });
		expect(mocks.clientFor).not.toHaveBeenCalled();
	});
});

describe("the policy file stays per network", () => {
	it("links and unlinks the preferred network's file as in v0.53.0", async () => {
		await caller.setRepoLink(link);
		await caller.setRepoLink(null);
		expect(mocks.setPolicyRepo.mock.calls).toEqual([
			["nb", link],
			["nb", null],
		]);
	});

	it("links the named network's file without storing the providerId", async () => {
		await caller.setRepoLink({ ...link, providerId: "ts" });
		expect(mocks.setPolicyRepo).toHaveBeenCalledWith("ts", link);
	});

	it("unlinks only the named network's file", async () => {
		await caller.unlinkRepo({ providerId: "ts" });
		expect(mocks.setPolicyRepo.mock.calls).toEqual([["ts", null]]);
	});
});
