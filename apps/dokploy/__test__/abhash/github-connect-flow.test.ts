import { beforeEach, describe, expect, it, vi } from "vitest";
import { createNodeRequest, createNodeResponse } from "../utils/node-http";

// One GitHub App, created on a personal account and then installed on an
// organization too. Octokit is replaced by this in-memory GitHub, and the
// database by a few arrays, so the setup callback, the hub service and the
// Repositories router run for real against both.
const gh = vi.hoisted(() => ({
	installations: {} as Record<
		string,
		{ account: { login: string; type: string }; repos: string[] }
	>,
	calls: { listRepos: 0 },
}));

const store = vi.hoisted(() => ({
	github: [] as Record<string, unknown>[],
	gitProvider: [] as Record<string, unknown>[],
	member: [] as Record<string, unknown>[],
	applications: [] as Record<string, unknown>[],
	compose: [] as Record<string, unknown>[],
}));

const caller = vi.hoisted(() => ({
	project: {
		create: vi.fn(async ({ name }: { name: string }) => ({
			project: { projectId: `proj-${name}` },
			environment: { environmentId: `env-${name}` },
		})),
		one: vi.fn(),
	},
	application: {
		create: vi.fn(async () => ({
			applicationId: "app-1",
			dockerfile: null,
			dockerContextPath: null,
			dockerBuildStage: null,
			herokuVersion: null,
			railpackVersion: null,
			publishDirectory: null,
			isStaticSpa: null,
			buildArgs: null,
			buildSecrets: null,
			createEnvFile: true,
		})),
		saveGithubProvider: vi.fn(async () => true),
		saveBuildType: vi.fn(async () => true),
		saveEnvironment: vi.fn(async () => true),
		deploy: vi.fn(async () => true),
	},
	compose: {
		create: vi.fn(),
		update: vi.fn(),
		saveEnvironment: vi.fn(),
		deploy: vi.fn(),
	},
	domain: { create: vi.fn(async () => ({})) },
}));

const mockValidateRequest = vi.hoisted(() => vi.fn());

type Cond =
	| { op: "eq"; key: string; val: unknown }
	| { op: "and"; parts: (Cond | undefined)[] }
	| { op: "in"; key: string; vals: unknown[] }
	| { op: "notNull"; key: string };

vi.mock("drizzle-orm", async (importOriginal) => {
	const actual = await importOriginal<typeof import("drizzle-orm")>();
	const key = (col: { name: string }) => col.name;
	return {
		...actual,
		eq: (col: { name: string }, val: unknown) => ({
			op: "eq",
			key: key(col),
			val,
		}),
		and: (...parts: unknown[]) => ({ op: "and", parts }),
		inArray: (col: { name: string }, vals: unknown[]) => ({
			op: "in",
			key: key(col),
			vals,
		}),
		isNotNull: (col: { name: string }) => ({ op: "notNull", key: key(col) }),
	};
});

vi.mock("@dokploy/server/db", async () => {
	const schema = await import("@dokploy/server/db/schema");
	const matches = (row: Record<string, unknown>, cond?: Cond): boolean => {
		if (!cond) return true;
		if (cond.op === "and") return cond.parts.every((p) => matches(row, p));
		if (cond.op === "in") return cond.vals.includes(row[cond.key]);
		if (cond.op === "notNull") return row[cond.key] != null;
		return String(row[cond.key]) === String(cond.val);
	};
	const withRelations = (
		table: string,
		row: Record<string, unknown>,
		rel?: Record<string, unknown>,
	) =>
		table === "github" && rel?.gitProvider
			? {
					...row,
					gitProvider: store.gitProvider.find(
						(p) => p.gitProviderId === row.gitProviderId,
					),
				}
			: row;
	const query = new Proxy(
		{},
		{
			get: (_t, table: keyof typeof store) => ({
				findFirst: async (opts?: { where?: Cond; with?: object }) => {
					const row = store[table].find((r) => matches(r, opts?.where));
					return row
						? withRelations(table, row, opts?.with as Record<string, unknown>)
						: undefined;
				},
				findMany: async (opts?: { where?: Cond; with?: object }) =>
					store[table]
						.filter((r) => matches(r, opts?.where))
						.map((r) =>
							withRelations(table, r, opts?.with as Record<string, unknown>),
						),
			}),
		},
	);
	const tableName = (t: unknown) =>
		t === schema.github
			? "github"
			: t === schema.gitProvider
				? "gitProvider"
				: "other";
	return {
		db: {
			query,
			update: (t: unknown) => ({
				set: (values: Record<string, unknown>) => ({
					where: (cond: Cond) => {
						const rows = (store[tableName(t) as keyof typeof store] ?? [])
							.filter((r) => matches(r, cond))
							.map((r) => Object.assign(r, values));
						return Object.assign(Promise.resolve(rows), {
							returning: async () => rows,
						});
					},
				}),
			}),
		},
		dbUrl: "postgres://mock:mock@localhost:5432/mock",
	};
});

const createGithub = vi.hoisted(
	() =>
		async (
			input: Record<string, unknown>,
			organizationId: string,
			userId: string,
			options: { sharedWithOrganization?: boolean } = {},
		) => {
			const n = store.github.length + 1;
			const provider = {
				gitProviderId: `gp-${n}`,
				name: input.name,
				providerType: "github",
				organizationId,
				userId,
				sharedWithOrganization: options.sharedWithOrganization ?? false,
			};
			const row = {
				...input,
				githubId: `gh-${n}`,
				githubInstallationId: null,
				gitProviderId: provider.gitProviderId,
			};
			store.gitProvider.push(provider);
			store.github.push(row);
			return row;
		},
);

vi.mock("@dokploy/server/services/github", () => ({ createGithub }));

vi.mock("@dokploy/server", async () => {
	const access = await import("@dokploy/server/services/git-provider");
	const providers = await import("@dokploy/server/utils/providers/github");
	return {
		createGithub,
		validateRequest: mockValidateRequest,
		deriveGithubApiUrl: providers.deriveGithubApiUrl,
		parseGithubBaseUrl: providers.parseGithubBaseUrl,
		haveGithubRequirements: providers.haveGithubRequirements,
		getAccessibleGitProviderIds: access.getAccessibleGitProviderIds,
		isInstanceOwner: vi.fn(async () => false),
	};
});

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

vi.mock("octokit", () => {
	const repo = (fullName: string) => {
		const [owner, name] = fullName.split("/");
		return {
			name,
			full_name: fullName,
			owner: { login: owner },
			private: true,
			archived: false,
			default_branch: "main",
			description: null,
			language: "TypeScript",
			pushed_at: "2026-12-01T00:00:00Z",
			html_url: `https://github.com/${fullName}`,
		};
	};
	return {
		Octokit: class {
			installationId?: string;
			constructor(opts: { auth?: { installationId?: string } }) {
				this.installationId = opts.auth?.installationId;
			}
			request = async () => ({
				data: {
					name: "Dokploy-test",
					html_url: "https://github.com/apps/dokploy-test",
					id: 42,
					client_id: "cid",
					client_secret: "csecret",
					webhook_secret: "wsecret",
					pem: "pem",
					owner: { login: "alice", type: "User" },
				},
			});
			rest = {
				apps: {
					getInstallation: async ({
						installation_id,
					}: {
						installation_id: number;
					}) => {
						const inst = gh.installations[String(installation_id)];
						if (!inst) throw new Error("Not Found");
						return { data: { account: { ...inst.account, avatar_url: null } } };
					},
					listReposAccessibleToInstallation: () => {
						gh.calls.listRepos++;
						const inst = gh.installations[String(this.installationId)];
						return (inst?.repos ?? []).map(repo);
					},
				},
			};
			paginate = async (method: () => unknown[]) => method();
		},
	};
});

const { default: setup } = await import(
	"@/server/routes/providers/github/setup"
);
const { forgetHubCache } = await import(
	"@dokploy/server/services/abhash/github/hub"
);
const { abhashGithubHubRouter } = await import(
	"@/server/api/routers/abhash/github-hub"
);

const ORG = "org-1";
const OWNER = "user-owner";
const MEMBER = "user-member";

const callback = async (state: string, installationId?: string) => {
	const params = new URLSearchParams({ code: "code-1", state });
	if (installationId) params.set("installation_id", installationId);
	const res = createNodeResponse();
	await setup(
		createNodeRequest({
			method: "GET",
			url: `/api/providers/github/setup?${params}`,
		}),
		res,
	);
	return res;
};

const hubAs = (userId: string, role: string) =>
	abhashGithubHubRouter.createCaller({
		session: { userId, activeOrganizationId: ORG },
		user: { id: userId, role, email: `${userId}@example.com` },
	} as Parameters<typeof abhashGithubHubRouter.createCaller>[0]);

const connectBoth = async () => {
	mockValidateRequest.mockResolvedValue({
		user: { id: OWNER },
		session: { activeOrganizationId: ORG },
	});
	await callback(`gh_init:${ORG}:${OWNER}:private`);
	const personal = store.github[0] as { githubId: string };
	await callback(`gh_setup:${personal.githubId}`, "100");
	await callback(`gh_setup:${personal.githubId}`, "200");
};

describe("connecting GitHub once", () => {
	beforeEach(() => {
		for (const rows of Object.values(store)) rows.length = 0;
		gh.calls.listRepos = 0;
		gh.installations = {
			"100": {
				account: { login: "alice", type: "User" },
				repos: ["alice/blog"],
			},
			"200": {
				account: { login: "acme", type: "Organization" },
				repos: ["acme/api", "acme/web"],
			},
		};
		// Keyed by SQL column name too, which is what the fake where reads.
		store.member.push(
			{ user_id: OWNER, organization_id: ORG, role: "owner" },
			{
				user_id: MEMBER,
				organization_id: ORG,
				role: "member",
				accessedGitProviders: [],
			},
		);
		forgetHubCache();
		vi.clearAllMocks();
	});

	it("keeps the personal install private and shares the org install", async () => {
		await connectBoth();

		expect(store.github).toHaveLength(2);
		const [personal, org] = store.github as {
			githubAppId: number;
			githubInstallationId: string;
			gitProviderId: string;
		}[];
		expect(personal?.githubInstallationId).toBe("100");
		expect(org?.githubInstallationId).toBe("200");
		expect(org?.githubAppId).toBe(personal?.githubAppId);

		const providers = store.gitProvider as {
			gitProviderId: string;
			name: string;
			sharedWithOrganization: boolean;
		}[];
		expect(providers[0]?.sharedWithOrganization).toBe(false);
		expect(providers[1]).toMatchObject({
			name: "GitHub · acme",
			sharedWithOrganization: true,
		});
	});

	it("doesn't add a row when the same installation comes back", async () => {
		await connectBoth();
		const personal = store.github[0] as { githubId: string };
		await callback(`gh_setup:${personal.githubId}`, "200");
		expect(store.github).toHaveLength(2);
	});

	it("shares an app made under an organization when the link says so", async () => {
		mockValidateRequest.mockResolvedValue({
			user: { id: OWNER },
			session: { activeOrganizationId: ORG },
		});
		await callback(`gh_init:${ORG}:${OWNER}:shared`);
		expect(store.gitProvider[0]).toMatchObject({
			sharedWithOrganization: true,
		});
	});

	it("lists repositories from both installations for the owner", async () => {
		await connectBoth();
		const { accounts } = await hubAs(OWNER, "owner").overview();
		expect(accounts.map((a) => [a.login, a.type])).toEqual([
			["alice", "User"],
			["acme", "Organization"],
		]);
		expect(accounts.flatMap((a) => a.repos.map((r) => r.fullName))).toEqual([
			"alice/blog",
			"acme/api",
			"acme/web",
		]);
	});

	it("shows a member the shared org repositories, not the private ones", async () => {
		await connectBoth();
		const { accounts } = await hubAs(MEMBER, "member").overview();
		expect(accounts.map((a) => a.login)).toEqual(["acme"]);
		expect(accounts[0]?.repos.map((r) => r.fullName)).toEqual([
			"acme/api",
			"acme/web",
		]);
	});

	it("shows a repository added on GitHub once the cache is forgotten", async () => {
		await connectBoth();
		const hub = hubAs(OWNER, "owner");
		await hub.overview();
		gh.installations["200"]?.repos.push("acme/docs");

		const cached = await hub.overview();
		expect(
			cached.accounts.flatMap((a) => a.repos.map((r) => r.fullName)),
		).not.toContain("acme/docs");

		forgetHubCache();
		const fresh = await hub.overview();
		expect(
			fresh.accounts.flatMap((a) => a.repos.map((r) => r.fullName)),
		).toContain("acme/docs");
	});

	it("refreshes the list when GitHub sends people back after a repo change", async () => {
		await connectBoth();
		const hub = hubAs(OWNER, "owner");
		await hub.overview();
		gh.installations["200"]?.repos.push("acme/docs");

		const org = store.github[1] as { githubId: string };
		await callback(`gh_setup:${org.githubId}`, "200");

		const { accounts } = await hub.overview();
		expect(accounts.flatMap((a) => a.repos.map((r) => r.fullName))).toContain(
			"acme/docs",
		);
	});

	it("tells the account types apart for the Settings prompt", async () => {
		await connectBoth();
		const [personal, org] = store.github as { githubId: string }[];
		expect(await hubAs(OWNER, "owner").accountTypes()).toEqual({
			[personal?.githubId as string]: "User",
			[org?.githubId as string]: "Organization",
		});
	});

	it("deploys an org repository through the regular procedures", async () => {
		await connectBoth();
		const org = store.github[1] as { githubId: string };
		const result = await hubAs(MEMBER, "member").deploy({
			githubId: org.githubId,
			owner: "acme",
			repo: "api",
			branch: "main",
			kind: "application",
			buildType: "dockerfile",
			name: "api",
			deployNow: true,
		});

		expect(caller.project.create).toHaveBeenCalledWith(
			expect.objectContaining({ name: "api" }),
		);
		expect(caller.application.create).toHaveBeenCalledWith(
			expect.objectContaining({ name: "api", environmentId: "env-api" }),
		);
		expect(caller.application.saveGithubProvider).toHaveBeenCalledWith(
			expect.objectContaining({
				applicationId: "app-1",
				githubId: org.githubId,
				owner: "acme",
				repository: "api",
				branch: "main",
				triggerType: "push",
			}),
		);
		expect(caller.application.saveBuildType).toHaveBeenCalledWith(
			expect.objectContaining({ buildType: "dockerfile" }),
		);
		expect(caller.application.deploy).toHaveBeenCalledWith({
			applicationId: "app-1",
		});
		expect(result).toMatchObject({
			type: "application",
			id: "app-1",
			environmentId: "env-api",
			projectId: "proj-api",
			deployed: true,
		});
	});

	it("refuses a member deploying from someone's private connection", async () => {
		await connectBoth();
		const personal = store.github[0] as { githubId: string };
		await expect(
			hubAs(MEMBER, "member").deploy({
				githubId: personal.githubId,
				owner: "alice",
				repo: "blog",
				branch: "main",
				kind: "application",
				buildType: "railpack",
				name: "blog",
				deployNow: true,
			}),
		).rejects.toThrow("isn't available to you");
		expect(caller.application.create).not.toHaveBeenCalled();
	});
});
