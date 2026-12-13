import {
	getAccessibleGitProviderIds,
	haveGithubRequirements,
} from "@dokploy/server";
import { db } from "@dokploy/server/db";
import { environments } from "@dokploy/server/db/schema";
import {
	deployedByRepo,
	detectRepository,
	forgetHubCache,
	installationAccount,
	installationRepos,
} from "@dokploy/server/services/abhash/github/hub";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "../../trpc";

type Ctx = { session: { userId: string; activeOrganizationId: string } };

const providersFor = async (ctx: Ctx) => {
	const accessible = await getAccessibleGitProviderIds(ctx.session);
	const rows = await db.query.github.findMany({ with: { gitProvider: true } });
	return rows.filter(
		(p) =>
			p.gitProvider.organizationId === ctx.session.activeOrganizationId &&
			accessible.has(p.gitProvider.gitProviderId) &&
			haveGithubRequirements(p),
	);
};

const providerFor = async (ctx: Ctx, githubId: string) => {
	const provider = (await providersFor(ctx)).find(
		(p) => p.githubId === githubId,
	);
	if (!provider)
		throw new TRPCError({
			code: "NOT_FOUND",
			message: "That GitHub connection isn't available to you.",
		});
	return provider;
};

const repoInput = z.object({
	githubId: z.string().min(1),
	owner: z.string().min(1).max(100),
	repo: z.string().min(1).max(100),
	branch: z.string().min(1).max(255),
});

const deployInput = repoInput.extend({
	kind: z.enum(["application", "compose"]),
	buildType: z.enum(["dockerfile", "railpack", "nixpacks"]),
	composePath: z.string().max(500).optional(),
	projectId: z.string().optional(),
	projectName: z.string().min(1).max(100).optional(),
	environmentId: z.string().optional(),
	serverId: z.string().nullable().optional(),
	name: z.string().min(1).max(100),
	env: z.string().max(100_000).optional(),
	domain: z
		.object({
			host: z.string().trim().min(1).max(253),
			port: z.number().int().min(1).max(65535),
			https: z.boolean().default(true),
			createDnsRecord: z
				.union([
					z.boolean(),
					z.object({
						proxied: z.boolean().optional(),
						overwrite: z.boolean().optional(),
					}),
				])
				.optional(),
		})
		.optional(),
	deployNow: z.boolean().default(true),
});

const projectOf = async (environmentId: string) =>
	(
		await db.query.environments.findFirst({
			where: eq(environments.environmentId, environmentId),
			columns: { projectId: true },
		})
	)?.projectId;

type DeployResult = {
	type: "application" | "compose";
	id: string;
	environmentId: string;
	projectId: string | undefined;
	deployed: boolean;
};

// The explicit return type keeps this router's type from depending on
// appRouter, which it calls back into.
const deployRepository = async (
	ctx: Ctx,
	input: z.infer<typeof deployInput>,
): Promise<DeployResult> => {
	await providerFor(ctx, input.githubId);
	// Through the regular procedures, so every permission check, audit
	// entry and validation of a manual setup applies here too.
	const { appRouter } = await import("../../root");
	const caller = appRouter.createCaller(ctx as never);

	let environmentId = input.environmentId;
	let projectId = input.projectId;
	if (!environmentId) {
		if (projectId) {
			const project = await caller.project.one({ projectId });
			environmentId =
				project.environments.find((e) => e.isDefault)?.environmentId ??
				project.environments[0]?.environmentId;
		} else {
			const created = await caller.project.create({
				name: input.projectName ?? input.repo,
				description: `From github.com/${input.owner}/${input.repo}`,
			});
			projectId = created.project.projectId;
			environmentId = created.environment?.environmentId;
		}
	}
	if (!environmentId)
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "That project has no environment to deploy into.",
		});

	const serverId = input.serverId ?? undefined;
	if (input.kind === "compose") {
		const stack = await caller.compose.create({
			name: input.name,
			environmentId,
			serverId,
			composeType: "docker-compose",
		});
		await caller.compose.update({
			composeId: stack.composeId,
			sourceType: "github",
			githubId: input.githubId,
			owner: input.owner,
			repository: input.repo,
			branch: input.branch,
			composePath: input.composePath ?? "./docker-compose.yml",
			triggerType: "push",
			autoDeploy: true,
		});
		if (input.env?.trim())
			await caller.compose.saveEnvironment({
				composeId: stack.composeId,
				env: input.env,
			});
		if (input.deployNow)
			await caller.compose.deploy({ composeId: stack.composeId });
		return {
			type: "compose" as const,
			id: stack.composeId,
			environmentId,
			projectId: projectId ?? (await projectOf(environmentId)),
			deployed: input.deployNow,
		};
	}

	const app = await caller.application.create({
		name: input.name,
		environmentId,
		serverId,
	});
	await caller.application.saveGithubProvider({
		applicationId: app.applicationId,
		githubId: input.githubId,
		owner: input.owner,
		repository: input.repo,
		branch: input.branch,
		buildPath: "/",
		triggerType: "push",
		enableSubmodules: false,
		watchPaths: [],
	});
	await caller.application.saveBuildType({
		applicationId: app.applicationId,
		buildType: input.buildType,
		dockerfile: app.dockerfile ?? "Dockerfile",
		dockerContextPath: app.dockerContextPath ?? "",
		dockerBuildStage: app.dockerBuildStage ?? "",
		herokuVersion: app.herokuVersion ?? "24",
		railpackVersion: app.railpackVersion ?? "0.15.4",
		publishDirectory: app.publishDirectory,
		isStaticSpa: app.isStaticSpa,
	});
	if (input.env?.trim())
		await caller.application.saveEnvironment({
			applicationId: app.applicationId,
			env: input.env,
			buildArgs: app.buildArgs ?? "",
			buildSecrets: app.buildSecrets ?? "",
			createEnvFile: app.createEnvFile,
		});
	if (input.domain)
		await caller.domain.create({
			applicationId: app.applicationId,
			domainType: "application",
			host: input.domain.host,
			port: input.domain.port,
			path: "/",
			https: input.domain.https,
			certificateType: input.domain.https ? "letsencrypt" : "none",
			customCertResolver: "",
			createDnsRecord: input.domain.createDnsRecord,
		});
	if (input.deployNow)
		await caller.application.deploy({ applicationId: app.applicationId });
	return {
		type: "application" as const,
		id: app.applicationId,
		environmentId,
		projectId: projectId ?? (await projectOf(environmentId)),
		deployed: input.deployNow,
	};
};

export const abhashGithubHubRouter = createTRPCRouter({
	overview: protectedProcedure
		.input(z.object({ refresh: z.boolean().optional() }).optional())
		.query(async ({ ctx, input }) => {
			if (input?.refresh) forgetHubCache();
			const providers = await providersFor(ctx);
			const accounts = await Promise.all(
				providers.map(async (p) => {
					try {
						const [account, repos] = await Promise.all([
							installationAccount(p),
							installationRepos(p),
						]);
						return { ...account, name: p.gitProvider.name, repos, error: null };
					} catch (error) {
						return {
							githubId: p.githubId,
							login: p.gitProvider.name,
							type: "Organization",
							avatarUrl: null,
							appUrl: p.githubAppName,
							name: p.gitProvider.name,
							repos: [],
							error:
								error instanceof Error
									? error.message
									: "GitHub didn't answer for this connection.",
						};
					}
				}),
			);
			const deployed = await deployedByRepo(
				ctx.session.activeOrganizationId,
				providers.map((p) => p.githubId),
			);
			return { accounts, deployed };
		}),

	// GitHub account type per connection, so Settings can tell an
	// organization's connection that nobody else can use yet.
	accountTypes: protectedProcedure.query(async ({ ctx }) => {
		const providers = await providersFor(ctx);
		const entries = await Promise.all(
			providers.map(async (p) => {
				const account = await installationAccount(p).catch(() => null);
				return account ? ([p.githubId, account.type] as const) : null;
			}),
		);
		return Object.fromEntries(
			entries.filter((e): e is NonNullable<typeof e> => e !== null),
		) as Record<string, string>;
	}),

	detect: protectedProcedure.input(repoInput).query(async ({ ctx, input }) => {
		const provider = await providerFor(ctx, input.githubId);
		return detectRepository(provider, input.owner, input.repo, input.branch);
	}),

	deploy: protectedProcedure
		.input(deployInput)
		.mutation(({ ctx, input }) => deployRepository(ctx, input)),
});
