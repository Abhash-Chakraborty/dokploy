import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	createDomain: vi.fn(),
	findPreviewDeploymentById: vi.fn(),
	checkServiceAccess: vi.fn(),
	assertDomainAllowed: vi.fn(),
	findDomainCertificateConflicts: vi.fn(async () => [] as string[]),
	hasPermission: vi.fn(async () => true),
	ensureDomainDnsRecord: vi.fn(),
	syncEdgeForDomain: vi.fn(async () => undefined),
}));

vi.mock("@dokploy/server", () => ({
	createDomain: mocks.createDomain,
	findPreviewDeploymentById: mocks.findPreviewDeploymentById,
	findDomainCertificateConflicts: mocks.findDomainCertificateConflicts,
}));
vi.mock("@dokploy/server/services/permission", () => ({
	checkServicePermissionAndAccess: mocks.checkServiceAccess,
	checkPermission: vi.fn(async () => undefined),
	hasPermission: mocks.hasPermission,
	getDomainRestriction: vi.fn(async () => null),
	assertDomainAllowed: mocks.assertDomainAllowed,
}));
vi.mock("@dokploy/server/services/abhash/edge", () => ({
	isEdgeForwarded: vi.fn(async () => false),
	syncEdgeForDomain: mocks.syncEdgeForDomain,
}));
vi.mock("@dokploy/server/services/abhash/edge/dns", () => ({
	ensureDomainDnsRecord: mocks.ensureDomainDnsRecord,
}));
vi.mock("@/server/api/utils/audit", () => ({
	audit: vi.fn(async () => undefined),
}));

const { domainRouter } = await import("@/server/api/routers/domain");

const callerAs = (role: string) =>
	domainRouter.createCaller({
		user: { id: "u1", role },
		session: { activeOrganizationId: "org-a" },
	} as never);

beforeEach(() => {
	vi.clearAllMocks();
	mocks.createDomain.mockResolvedValue({
		domainId: "d1",
		host: "x.example.com",
	});
	mocks.findPreviewDeploymentById.mockResolvedValue({ applicationId: "app-1" });
});

describe("domain.create — authorized users still create domains", () => {
	for (const role of ["owner", "admin", "member"]) {
		it(`${role} with access creates an application domain`, async () => {
			mocks.checkServiceAccess.mockResolvedValue(undefined);
			const result = await callerAs(role).create({
				host: "x.example.com",
				applicationId: "app-1",
				domainType: "application",
				customCertResolver: "",
			} as never);
			expect(mocks.checkServiceAccess).toHaveBeenCalledWith(
				expect.anything(),
				"app-1",
				{ domain: ["create"] },
			);
			expect(mocks.createDomain).toHaveBeenCalledTimes(1);
			expect(result.certificateConflicts).toEqual([]);
		});
	}

	it("returns certificate conflicts for the new domain's host", async () => {
		mocks.checkServiceAccess.mockResolvedValue(undefined);
		mocks.findDomainCertificateConflicts.mockResolvedValueOnce([
			"x.example.com",
		]);
		const result = await callerAs("owner").create({
			host: "x.example.com",
			applicationId: "app-1",
			domainType: "application",
			customCertResolver: "",
		} as never);
		expect(mocks.findDomainCertificateConflicts).toHaveBeenCalledWith(
			expect.objectContaining({ domainId: "d1" }),
		);
		expect(result.certificateConflicts).toEqual(["x.example.com"]);
	});

	it("still authorizes and creates when domainType is omitted", async () => {
		mocks.checkServiceAccess.mockResolvedValue(undefined);
		await callerAs("member").create({
			host: "x.example.com",
			applicationId: "app-1",
			customCertResolver: "",
		} as never);
		expect(mocks.checkServiceAccess).toHaveBeenCalledWith(
			expect.anything(),
			"app-1",
			{ domain: ["create"] },
		);
		expect(mocks.createDomain).toHaveBeenCalledTimes(1);
	});
});

describe("domain.create — unauthorized is blocked", () => {
	it("rejects when the caller lacks access to the service (even with omitted domainType)", async () => {
		mocks.checkServiceAccess.mockRejectedValue(
			Object.assign(new Error("UNAUTHORIZED"), { code: "UNAUTHORIZED" }),
		);
		await expect(
			callerAs("member").create({
				host: "x.example.com",
				applicationId: "victim-app",
				customCertResolver: "",
			} as never),
		).rejects.toBeTruthy();
		expect(mocks.createDomain).not.toHaveBeenCalled();
	});

	it("rejects when no service id is provided", async () => {
		await expect(
			callerAs("owner").create({
				host: "x.example.com",
				customCertResolver: "",
			} as never),
		).rejects.toBeTruthy();
		expect(mocks.createDomain).not.toHaveBeenCalled();
	});
});

describe("domain.create — DNS record", () => {
	it("saves the domain and returns a warning when the record fails", async () => {
		mocks.checkServiceAccess.mockResolvedValue(undefined);
		mocks.ensureDomainDnsRecord.mockResolvedValueOnce({
			ok: false,
			warning: "The DNS record was not created: rate limited",
		});
		const result = await callerAs("owner").create({
			host: "x.example.com",
			applicationId: "app-1",
			domainType: "application",
			customCertResolver: "",
			createDnsRecord: true,
		} as never);
		expect(mocks.createDomain).toHaveBeenCalledTimes(1);
		expect(mocks.createDomain.mock.calls[0]?.[0]).not.toHaveProperty(
			"createDnsRecord",
		);
		expect(mocks.syncEdgeForDomain).toHaveBeenCalledTimes(1);
		expect(result.dnsRecord).toEqual({
			ok: false,
			warning: "The DNS record was not created: rate limited",
		});
	});

	it("creates the record with the service's domain rights alone, guarding overwrites", async () => {
		mocks.checkServiceAccess.mockResolvedValue(undefined);
		mocks.hasPermission.mockImplementation(async () => false);
		mocks.createDomain.mockResolvedValueOnce({
			domainId: "d1",
			host: "x.example.com",
			applicationId: "app-1",
		});
		mocks.ensureDomainDnsRecord.mockResolvedValueOnce({
			ok: true,
			zone: "example.com",
			ip: "203.0.113.10",
			changed: true,
		});
		try {
			const result = await callerAs("member").create({
				host: "x.example.com",
				applicationId: "app-1",
				domainType: "application",
				customCertResolver: "",
				createDnsRecord: { overwrite: true },
			} as never);
			expect(mocks.ensureDomainDnsRecord).toHaveBeenCalledWith(
				"org-a",
				expect.objectContaining({ host: "x.example.com" }),
				expect.objectContaining({
					overwrite: true,
					mayReplace: expect.any(Function),
				}),
			);
			expect(result.dnsRecord).toMatchObject({ ok: true });
		} finally {
			mocks.hasPermission.mockImplementation(async () => true);
		}
	});

	it("does not touch DNS unless asked", async () => {
		mocks.checkServiceAccess.mockResolvedValue(undefined);
		const result = await callerAs("owner").create({
			host: "x.example.com",
			applicationId: "app-1",
			domainType: "application",
			customCertResolver: "",
		} as never);
		expect(mocks.ensureDomainDnsRecord).not.toHaveBeenCalled();
		expect(result.dnsRecord).toBeUndefined();
	});
});

describe("domain.create — role domain restriction", () => {
	it("keeps the restriction error as FORBIDDEN and does not create", async () => {
		mocks.checkServiceAccess.mockResolvedValue(undefined);
		mocks.assertDomainAllowed.mockImplementation(() => {
			throw new TRPCError({
				code: "FORBIDDEN",
				message: "Your role can only use domains matching: *.lab.acme.com",
			});
		});
		await expect(
			callerAs("dev").create({
				host: "evil.com",
				applicationId: "app-1",
				domainType: "application",
				customCertResolver: "",
			} as never),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(mocks.createDomain).not.toHaveBeenCalled();
	});
});
