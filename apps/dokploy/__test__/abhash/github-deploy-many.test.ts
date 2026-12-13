import { beforeEach, describe, expect, it, vi } from "vitest";

let seq = 0;
const caller = vi.hoisted(() => ({
	project: {
		create: vi.fn(async ({ name }: { name: string }) => ({
			project: { projectId: `proj-${name}` },
			environment: { environmentId: `env-${name}` },
		})),
		one: vi.fn(async () => ({
			environments: [
				{ environmentId: "env-staging", isDefault: false },
				{ environmentId: "env-prod", isDefault: true },
			],
		})),
	},
	application: {
		create: vi.fn(),
		saveGithubProvider: vi.fn(async () => true),
		saveBuildType: vi.fn(async () => true),
		saveEnvironment: vi.fn(async () => true),
		deploy: vi.fn(async () => true),
	},
	compose: {
		create: vi.fn(),
		update: vi.fn(async () => ({})),
		saveEnvironment: vi.fn(async () => ({})),
		deploy: vi.fn(async () => true),
	},
	domain: { create: vi.fn(async () => ({})) },
}));

vi.mock("@dokploy/server/db", () => ({
	db: {
		query: {
			github: {
				findMany: async () => [
					{
						githubId: "gh-1",
						githubAppId: 1,
						githubAppName: "https://github.com/apps/x",
						githubPrivateKey: "key",
						githubInstallationId: "100",
						githubUrl: "https://github.com",
						gitProvider: { gitProviderId: "gp-1", organizationId: "org-1" },
					},
				],
			},
			environments: {
				findFirst: async () => ({ projectId: "proj-existing" }),
			},
		},
	},
	dbUrl: "postgres://mock:mock@localhost:5432/mock",
}));

vi.mock("@dokploy/server", () => ({
	getAccessibleGitProviderIds: vi.fn(async () => new Set(["gp-1"])),
	haveGithubRequirements: () => true,
	validateRequest: vi.fn(),
	isInstanceOwner: vi.fn(async () => false),
}));

vi.mock("@dokploy/server/services/abhash/entitlements", () => ({
	isEntitled: vi.fn(async () => false),
	getOrganizationOwnerId: vi.fn(),
}));
vi.mock("@dokploy/server/lib/auth", () => ({ validateRequest: vi.fn() }));
vi.mock("@dokploy/server/services/permission", () => ({
	hasPermission: vi.fn(async () => true),
}));
vi.mock("@/server/api/root", () => ({
	appRouter: { createCaller: () => caller },
}));

const { abhashGithubHubRouter } = await import(
	"@/server/api/routers/abhash/github-hub"
);

const hub = () =>
	abhashGithubHubRouter.createCaller({
		session: { userId: "u-1", activeOrganizationId: "org-1" },
		user: { id: "u-1", role: "owner", email: "u-1@example.com" },
	} as Parameters<typeof abhashGithubHubRouter.createCaller>[0]);

const repo = {
	githubId: "gh-1",
	owner: "acme",
	repo: "shop",
	branch: "main",
};

const web = {
	ref: "web",
	name: "web",
	kind: "application" as const,
	buildType: "railpack" as const,
	buildPath: "/",
	watchPaths: ["apps/web/**", "packages/ui/**", "pnpm-lock.yaml"],
	buildCommand: "pnpm turbo run build --filter=@acme/web",
	startCommand: "pnpm --filter @acme/web run start",
	env: "API_URL=http://{{api}}:4000\nSECRET=x",
	domain: { host: "shop.example.com", port: 3000, https: true },
};

const api = {
	ref: "api",
	name: "api",
	kind: "application" as const,
	buildType: "dockerfile" as const,
	buildPath: "/",
	dockerfile: "apps/api/Dockerfile",
	dockerContextPath: ".",
	watchPaths: ["apps/api/**"],
};

const stack = {
	ref: "acme",
	name: "acme",
	kind: "compose" as const,
	buildType: "dockerfile" as const,
	composePath: "./infra/compose.yaml",
	watchPaths: ["infra/**"],
	env: "DB_HOST={{api}}",
};

describe("githubHub.deployMany", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		seq = 0;
		caller.application.create.mockImplementation(
			async ({ name }: { name: string }) => ({
				applicationId: `app-${name}`,
				appName: `shop-${name}-${++seq}`,
				dockerfile: null,
				dockerContextPath: null,
				dockerBuildStage: null,
				herokuVersion: null,
				railpackVersion: null,
				publishDirectory: null,
				isStaticSpa: null,
			}),
		);
		caller.compose.create.mockImplementation(
			async ({ name }: { name: string }) => ({
				composeId: `compose-${name}`,
				appName: `shop-${name}-c`,
			}),
		);
	});

	it("creates one project with every service, then deploys them in order", async () => {
		const result = await hub().deployMany({
			...repo,
			services: [web, api, stack],
		});

		expect(caller.project.create).toHaveBeenCalledTimes(1);
		expect(result.projectId).toBe("proj-shop");
		expect(result.environmentId).toBe("env-shop");
		expect(result.services).toEqual([
			expect.objectContaining({
				ref: "web",
				id: "app-web",
				created: true,
				deployed: true,
				error: null,
			}),
			expect.objectContaining({
				ref: "api",
				id: "app-api",
				created: true,
				deployed: true,
			}),
			expect.objectContaining({
				ref: "acme",
				type: "compose",
				id: "compose-acme",
				deployed: true,
			}),
		]);

		expect(caller.application.saveGithubProvider).toHaveBeenCalledWith(
			expect.objectContaining({
				applicationId: "app-web",
				buildPath: "/",
				watchPaths: web.watchPaths,
				repository: "shop",
				branch: "main",
			}),
		);
		expect(caller.application.saveBuildType).toHaveBeenCalledWith(
			expect.objectContaining({
				applicationId: "app-api",
				buildType: "dockerfile",
				dockerfile: "apps/api/Dockerfile",
				dockerContextPath: ".",
			}),
		);
		expect(caller.compose.update).toHaveBeenCalledWith(
			expect.objectContaining({
				composePath: "./infra/compose.yaml",
				watchPaths: ["infra/**"],
			}),
		);

		const deployOrder = [
			...caller.application.deploy.mock.invocationCallOrder,
			...caller.compose.deploy.mock.invocationCallOrder,
		];
		const lastCreate = Math.max(
			...caller.application.create.mock.invocationCallOrder,
			...caller.compose.create.mock.invocationCallOrder,
		);
		expect(Math.min(...deployOrder)).toBeGreaterThan(lastCreate);
	});

	it("fills in service names and the Railpack commands", async () => {
		await hub().deployMany({ ...repo, services: [web, api, stack] });
		const apiName = (await caller.application.create.mock.results[1]?.value)
			.appName;
		expect(caller.application.saveEnvironment).toHaveBeenCalledWith(
			expect.objectContaining({
				applicationId: "app-web",
				env: [
					`API_URL=http://${apiName}:4000`,
					"SECRET=x",
					"RAILPACK_BUILD_CMD=pnpm turbo run build --filter=@acme/web",
					"RAILPACK_START_CMD=pnpm --filter @acme/web run start",
				].join("\n"),
			}),
		);
		expect(caller.compose.saveEnvironment).toHaveBeenCalledWith({
			composeId: "compose-acme",
			env: `DB_HOST=${apiName}`,
		});
		expect(caller.domain.create).toHaveBeenCalledTimes(1);
		expect(caller.domain.create).toHaveBeenCalledWith(
			expect.objectContaining({
				applicationId: "app-web",
				host: "shop.example.com",
				certificateType: "letsencrypt",
			}),
		);
	});

	it("keeps going when one service fails, and reports it", async () => {
		caller.application.create.mockImplementationOnce(async () => {
			throw new Error("Application with this 'AppName' already exists");
		});
		const result = await hub().deployMany({
			...repo,
			services: [web, api],
		});
		expect(result.services[0]).toMatchObject({
			created: false,
			deployed: false,
			error: "Application with this 'AppName' already exists",
		});
		expect(result.services[1]).toMatchObject({ created: true, deployed: true });
		expect(caller.application.deploy).toHaveBeenCalledTimes(1);
	});

	it("adds to an existing project's default environment without deploying", async () => {
		const result = await hub().deployMany({
			...repo,
			projectId: "proj-existing",
			services: [api],
			deployNow: false,
		});
		expect(caller.project.create).not.toHaveBeenCalled();
		expect(caller.application.create).toHaveBeenCalledWith(
			expect.objectContaining({ environmentId: "env-prod" }),
		);
		expect(result.services[0]).toMatchObject({
			created: true,
			deployed: false,
		});
		expect(caller.application.deploy).not.toHaveBeenCalled();
	});

	it("refuses a connection the user can't use", async () => {
		await expect(
			hub().deployMany({ ...repo, githubId: "gh-other", services: [api] }),
		).rejects.toThrow("That GitHub connection isn't available to you.");
	});
});
