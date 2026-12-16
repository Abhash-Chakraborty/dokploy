import {
	MASK,
	maskEnvText,
	redactText,
} from "@dokploy/server/services/abhash/agents/redact";
import {
	type Caller,
	DATABASE_TYPES,
	defined,
	ID_KEY,
	oneOf,
	opt,
	optAllowEmpty,
	optBool,
	optNum,
	optStrings,
	req,
	routerFor,
	type ServiceType,
	serviceArgs,
	serviceTypeSchema,
} from "./args";
import type { McpTool } from "./tools";

type Row = Record<string, unknown>;

const readService = async (caller: Caller, type: ServiceType, id: string) =>
	(await routerFor(caller, type).one?.({ [ID_KEY[type]]: id })) as Row;

/** Variable names from a KEY=value block, never the values. */
export const variableNames = (text: unknown) =>
	typeof text === "string"
		? text
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => line && !line.startsWith("#") && line.includes("="))
				.map((line) =>
					line
						.slice(0, line.indexOf("="))
						.replace(/^export\s+/, "")
						.trim(),
				)
		: [];

const masked = (text: unknown) =>
	typeof text === "string" ? maskEnvText(text) : "";

const serviceIdProps = (types?: readonly string[]) => ({
	serviceType: serviceTypeSchema(types),
	serviceId: {
		type: "string",
		description:
			"The service's id (applicationId, composeId, postgresId, ...), from list_services.",
	},
});

const APP_OR_COMPOSE = ["application", "compose"] as const;
const APP_OR_DATABASE = ["application", ...DATABASE_TYPES] as const;

export const BUILD_TYPES = [
	"dockerfile",
	"railpack",
	"nixpacks",
	"heroku_buildpacks",
	"paketo_buildpacks",
	"static",
] as const;

const DEFAULT_RAILPACK_VERSION = "0.15.4";

/**
 * Mirrors the build form: fields that don't belong to the chosen build type
 * are cleared, so a switch from dockerfile to railpack doesn't leave a stale
 * Dockerfile path behind.
 */
export const saveBuildSettings = async (
	caller: Caller,
	applicationId: string,
	args: Record<string, unknown>,
) => {
	const current = (await caller.application.one({ applicationId })) as Row;
	const buildType = args.buildType
		? oneOf(args.buildType, "buildType", BUILD_TYPES)
		: (current.buildType as (typeof BUILD_TYPES)[number]);
	const pick = (key: string) =>
		(optAllowEmpty(args[key]) ?? (current[key] as string | null)) || null;
	const isStaticSpa = optBool(args.isStaticSpa) ?? !!current.isStaticSpa;
	await caller.application.saveBuildType({
		applicationId,
		buildType,
		dockerfile:
			buildType === "dockerfile" ? (pick("dockerfile") ?? "Dockerfile") : null,
		dockerContextPath:
			buildType === "dockerfile" ? pick("dockerContextPath") : null,
		dockerBuildStage:
			buildType === "dockerfile" ? pick("dockerBuildStage") : null,
		publishDirectory:
			buildType === "nixpacks" ? pick("publishDirectory") : null,
		herokuVersion:
			buildType === "heroku_buildpacks" ? pick("herokuVersion") : null,
		railpackVersion:
			buildType === "railpack"
				? (pick("railpackVersion") ?? DEFAULT_RAILPACK_VERSION)
				: null,
		isStaticSpa:
			buildType === "static" || buildType === "nixpacks" ? isStaticSpa : null,
	});
	return buildSettingsOf(
		(await caller.application.one({ applicationId })) as Row,
	);
};

const buildSettingsOf = (app: Row) => ({
	applicationId: app.applicationId,
	buildType: app.buildType,
	dockerfile: app.dockerfile ?? null,
	dockerContextPath: app.dockerContextPath ?? null,
	dockerBuildStage: app.dockerBuildStage ?? null,
	publishDirectory: app.publishDirectory ?? null,
	isStaticSpa: app.isStaticSpa ?? null,
	herokuVersion: app.herokuVersion ?? null,
	railpackVersion: app.railpackVersion ?? null,
	buildPath: sourceOf("application", app).buildPath ?? null,
	cleanCache: app.cleanCache ?? false,
});

type Provider = "github" | "gitlab" | "bitbucket" | "gitea" | "git";

/** Column names per git provider; the same names on applications and compose. */
const GIT_FIELDS: Record<
	Provider,
	{
		id: string;
		owner?: string;
		repository: string;
		branch: string;
		buildPath: string;
	}
> = {
	github: {
		id: "githubId",
		owner: "owner",
		repository: "repository",
		branch: "branch",
		buildPath: "buildPath",
	},
	gitlab: {
		id: "gitlabId",
		owner: "gitlabOwner",
		repository: "gitlabRepository",
		branch: "gitlabBranch",
		buildPath: "gitlabBuildPath",
	},
	bitbucket: {
		id: "bitbucketId",
		owner: "bitbucketOwner",
		repository: "bitbucketRepository",
		branch: "bitbucketBranch",
		buildPath: "bitbucketBuildPath",
	},
	gitea: {
		id: "giteaId",
		owner: "giteaOwner",
		repository: "giteaRepository",
		branch: "giteaBranch",
		buildPath: "giteaBuildPath",
	},
	git: {
		id: "customGitSSHKeyId",
		repository: "customGitUrl",
		branch: "customGitBranch",
		buildPath: "customGitBuildPath",
	},
};

const isGitProvider = (value: unknown): value is Provider =>
	typeof value === "string" && value in GIT_FIELDS;

const sourceOf = (type: "application" | "compose", row: Row) => {
	const provider = row.sourceType;
	const fields = isGitProvider(provider) ? GIT_FIELDS[provider] : null;
	return {
		serviceType: type,
		serviceId: row[ID_KEY[type]],
		name: row.name,
		appName: row.appName,
		description: row.description ?? null,
		provider,
		autoDeploy: row.autoDeploy ?? null,
		triggerType: row.triggerType ?? null,
		watchPaths: row.watchPaths ?? [],
		enableSubmodules: row.enableSubmodules ?? false,
		...(fields
			? {
					providerId: row[fields.id] ?? null,
					owner: fields.owner ? (row[fields.owner] ?? null) : null,
					repository: row[fields.repository] ?? null,
					branch: row[fields.branch] ?? null,
					buildPath:
						type === "application"
							? (row[fields.buildPath] ?? null)
							: undefined,
				}
			: {}),
		...(provider === "gitlab"
			? {
					gitlabProjectId: row.gitlabProjectId ?? null,
					gitlabPathNamespace: row.gitlabPathNamespace ?? null,
				}
			: {}),
		...(provider === "bitbucket"
			? { bitbucketRepositorySlug: row.bitbucketRepositorySlug ?? null }
			: {}),
		...(provider === "docker"
			? {
					dockerImage: row.dockerImage ?? null,
					registryUrl: row.registryUrl ?? null,
					registryUsername: row.username ?? null,
				}
			: {}),
		...(type === "compose"
			? { composePath: row.composePath, composeType: row.composeType }
			: {}),
	};
};

const SOURCE_KEYS = [
	"provider",
	"providerId",
	"owner",
	"repository",
	"branch",
	"buildPath",
	"watchPaths",
	"triggerType",
	"enableSubmodules",
	"gitlabProjectId",
	"gitlabPathNamespace",
	"bitbucketRepositorySlug",
	"dockerImage",
	"registryUrl",
	"registryUsername",
	"registryPassword",
];

export const SOURCE_PROPERTIES = {
	provider: {
		type: "string",
		enum: ["github", "gitlab", "bitbucket", "gitea", "git", "docker", "raw"],
		description:
			"Where the code comes from. git is any URL (with sshKeyId for private repos), docker is a prebuilt image (applications only), raw is a compose file stored in Dokploy (compose only). Defaults to the current source.",
	},
	providerId: {
		type: "string",
		description:
			"The connected account to read the repository with: providerId from list_git_providers (githubId, gitlabId, ...). For provider git, the SSH key id for a private repository.",
	},
	owner: {
		type: "string",
		description: "Repository owner (user, organization or GitLab namespace).",
	},
	repository: {
		type: "string",
		description:
			"Repository name, as list_git_repositories reports it. For provider git, the clone URL.",
	},
	branch: { type: "string", description: "Branch to build from." },
	buildPath: {
		type: "string",
		description:
			"Folder in the repository the build runs in, e.g. / or /apps/web. Applications only.",
	},
	watchPaths: {
		type: "array",
		items: { type: "string" },
		description:
			"Only pushes touching these paths (globs) trigger an auto-deploy. Empty list watches everything.",
	},
	triggerType: {
		type: "string",
		enum: ["push", "tag"],
		description: "Auto-deploy on every push to the branch, or only on tags.",
	},
	enableSubmodules: {
		type: "boolean",
		description: "Clone git submodules too.",
	},
	gitlabProjectId: {
		type: "number",
		description: "GitLab only: the project id from list_git_repositories.",
	},
	gitlabPathNamespace: {
		type: "string",
		description:
			"GitLab only: path with namespace from list_git_repositories. Defaults to owner/repository.",
	},
	bitbucketRepositorySlug: {
		type: "string",
		description: "Bitbucket only: the repository slug. Defaults to repository.",
	},
	dockerImage: {
		type: "string",
		description:
			"provider docker: the image to run, e.g. ghcr.io/acme/web:1.2.",
	},
	registryUrl: {
		type: "string",
		description: "provider docker: registry host for a private image.",
	},
	registryUsername: {
		type: "string",
		description: "provider docker: registry user for a private image.",
	},
	registryPassword: {
		type: "string",
		description:
			"provider docker: registry password or token. Stored, never returned. Omit to keep the current one.",
	},
} as const;

const gitInput = (
	provider: Provider,
	current: Row,
	args: Record<string, unknown>,
	type: "application" | "compose",
) => {
	const fields = GIT_FIELDS[provider];
	const same = current.sourceType === provider;
	const keep = (column: string) => (same ? current[column] : undefined);
	const owner = opt(args.owner) ?? (fields.owner ? keep(fields.owner) : null);
	const repository = opt(args.repository) ?? keep(fields.repository);
	const out: Row = {
		// A git URL needs no account; its optional SSH key is left unset, not null.
		[fields.id]:
			opt(args.providerId) ??
			keep(fields.id) ??
			(provider === "git" ? undefined : null),
		[fields.repository]: repository,
		[fields.branch]: opt(args.branch) ?? keep(fields.branch),
		watchPaths:
			optStrings(args.watchPaths, "watchPaths") ??
			(current.watchPaths as string[] | null) ??
			[],
		enableSubmodules:
			optBool(args.enableSubmodules) ?? !!current.enableSubmodules,
	};
	if (fields.owner) out[fields.owner] = owner;
	if (type === "application") {
		out[fields.buildPath] =
			opt(args.buildPath) ?? keep(fields.buildPath) ?? "/";
	}
	if (provider === "gitlab") {
		out.gitlabProjectId =
			optNum(args.gitlabProjectId, "gitlabProjectId") ??
			keep("gitlabProjectId");
		out.gitlabPathNamespace =
			opt(args.gitlabPathNamespace) ??
			(opt(args.repository) || opt(args.owner)
				? `${owner}/${repository}`
				: keep("gitlabPathNamespace"));
	}
	if (provider === "bitbucket") {
		out.bitbucketRepositorySlug =
			opt(args.bitbucketRepositorySlug) ??
			(opt(args.repository) ? repository : keep("bitbucketRepositorySlug"));
	}
	return out;
};

/**
 * Applies source changes through the same procedures as the Source tab, so
 * branch names are validated and a git account the caller can't use is
 * refused there.
 */
export const saveSource = async (
	caller: Caller,
	type: "application" | "compose",
	id: string,
	args: Record<string, unknown>,
) => {
	const current = await readService(caller, type, id);
	const general = defined({
		name: opt(args.name),
		description: optAllowEmpty(args.description),
		autoDeploy: optBool(args.autoDeploy),
	});
	const touchesSource = SOURCE_KEYS.some((key) => args[key] !== undefined);
	const provider = (opt(args.provider) ?? current.sourceType) as string;

	if (type === "compose") {
		if (provider === "docker") {
			throw new Error("Compose services can't use a docker image source");
		}
		const source =
			touchesSource && isGitProvider(provider)
				? gitInput(provider, current, args, "compose")
				: {};
		await caller.compose.update({
			composeId: id,
			...general,
			...source,
			...(touchesSource ? { sourceType: provider as "github" } : {}),
			...defined({ triggerType: opt(args.triggerType) as "push" | undefined }),
		} as never);
	} else {
		const triggerType = opt(args.triggerType) as "push" | "tag" | undefined;
		if (Object.keys(general).length || (triggerType && provider !== "github")) {
			await caller.application.update({
				applicationId: id,
				...general,
				...(provider !== "github" && triggerType ? { triggerType } : {}),
			});
		}
		if (touchesSource) {
			if (provider === "raw") {
				throw new Error("raw is a compose source; applications use docker");
			}
			if (provider === "docker") {
				await caller.application.update({
					applicationId: id,
					sourceType: "docker",
					...defined({
						dockerImage: opt(args.dockerImage),
						registryUrl: optAllowEmpty(args.registryUrl),
						username: optAllowEmpty(args.registryUsername),
						password: optAllowEmpty(args.registryPassword),
					}),
				});
			} else if (isGitProvider(provider)) {
				const input = {
					applicationId: id,
					...gitInput(provider, current, args, "application"),
				};
				const save = {
					github: () =>
						caller.application.saveGithubProvider({
							...input,
							triggerType:
								triggerType ??
								(current.triggerType as "push" | "tag" | null) ??
								"push",
						} as never),
					gitlab: () => caller.application.saveGitlabProvider(input as never),
					bitbucket: () =>
						caller.application.saveBitbucketProvider(input as never),
					gitea: () => caller.application.saveGiteaProvider(input as never),
					git: () => caller.application.saveGitProvider(input as never),
				}[provider];
				await save();
			} else {
				throw new Error(
					`A ${provider} source can't be edited here; pass provider to switch to a repository or image`,
				);
			}
		}
	}
	return sourceOf(type, await readService(caller, type, id));
};

const MB = 1024 * 1024;
const NANO = 1_000_000_000;

const toMb = (bytes: unknown) =>
	typeof bytes === "string" && bytes ? Math.round(Number(bytes) / MB) : null;
const toCpus = (nano: unknown) =>
	typeof nano === "string" && nano ? Number(nano) / NANO : null;

/** Swarm keeps health check durations in nanoseconds. */
const seconds = (ns: unknown) => (typeof ns === "number" ? ns / NANO : null);

const resourcesOf = (type: ServiceType, row: Row) => {
	const health = row.healthCheckSwarm as Row | null | undefined;
	return {
		serviceType: type,
		serviceId: row[ID_KEY[type]],
		memoryLimitMb: toMb(row.memoryLimit),
		memoryReservationMb: toMb(row.memoryReservation),
		cpuLimit: toCpus(row.cpuLimit),
		cpuReservation: toCpus(row.cpuReservation),
		replicas: row.replicas ?? 1,
		healthCheck: health
			? {
					test: health.Test ?? null,
					intervalSeconds: seconds(health.Interval),
					timeoutSeconds: seconds(health.Timeout),
					startPeriodSeconds: seconds(health.StartPeriod),
					retries: health.Retries ?? null,
				}
			: null,
		restartPolicy: row.restartPolicySwarm ?? null,
	};
};

const healthCheckInput = (value: unknown) => {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("`healthCheck` must be an object");
	}
	const check = value as Row;
	const test =
		optStrings(check.test, "healthCheck.test") ??
		(opt(check.command) ? ["CMD-SHELL", check.command as string] : undefined);
	if (!test) {
		throw new Error(
			"`healthCheck` needs `command` (a shell command) or `test` (Docker's array form)",
		);
	}
	const ns = (key: string) => {
		const secs = optNum(check[key], `healthCheck.${key}`);
		return secs === undefined ? undefined : Math.round(secs * NANO);
	};
	return defined({
		Test: test,
		Interval: ns("intervalSeconds"),
		Timeout: ns("timeoutSeconds"),
		StartPeriod: ns("startPeriodSeconds"),
		Retries: optNum(check.retries, "healthCheck.retries"),
	});
};

const resourceValue = (value: unknown, name: string, scale: number) => {
	if (value === 0) return null;
	const num = optNum(value, name);
	if (num === undefined) return undefined;
	if (num < 0) throw new Error(`\`${name}\` can't be negative`);
	return String(Math.round(num * scale));
};

export const SERVICE_TOOLS: McpTool[] = [
	{
		name: "get_service_server",
		description:
			"Which server a service runs on: its name, IP address and status, and the public IP its domains' DNS should point at. A service on the Dokploy host itself reports server null. Use it before creating DNS records or when a service is unreachable.",
		annotations: { readOnlyHint: true },
		needs: "service:read",
		inputSchema: {
			type: "object",
			properties: serviceIdProps(),
			required: ["serviceType", "serviceId"],
		},
		run: async (caller, args) => {
			const { serviceType, id } = serviceArgs(args);
			// Interim: until the access work adds a dedicated procedure, the
			// server comes from the service's own query, which already checks
			// read access to the service.
			const row = await readService(caller, serviceType, id);
			const server = row.server as Row | null | undefined;
			let publicTarget: Row | null = null;
			if (serviceType === "application" || serviceType === "compose") {
				publicTarget = (await caller.dnsSetup
					.serviceTarget({ [ID_KEY[serviceType]]: id })
					.catch(() => null)) as Row | null;
			}
			return {
				serviceType,
				serviceId: id,
				appName: row.appName,
				server: server
					? {
							serverId: server.serverId,
							name: server.name,
							ipAddress: server.ipAddress,
							status: server.serverStatus,
						}
					: null,
				runsOn: server ? "remote server" : "the Dokploy host",
				publicIpv4: publicTarget?.ipv4 ?? null,
				publicIpv6: publicTarget?.ipv6 ?? null,
				...(publicTarget?.message ? { note: publicTarget.message } : {}),
			};
		},
	},
	{
		name: "start_service",
		description:
			"Start a stopped application, compose stack or database with its current image and settings. No build, no redeploy.",
		annotations: { destructiveHint: false, idempotentHint: true },
		needs: "deployment:create",
		inputSchema: {
			type: "object",
			properties: serviceIdProps(),
			required: ["serviceType", "serviceId"],
		},
		run: async (caller, args) => {
			const { serviceType, id, input } = serviceArgs(args);
			await routerFor(caller, serviceType).start?.(input);
			return { serviceType, serviceId: id, status: "started" };
		},
	},
	{
		name: "stop_service",
		description:
			"Stop an application, compose stack or database. Its containers go away until start_service; data in volumes stays.",
		annotations: { destructiveHint: true, idempotentHint: true },
		needs: "deployment:create",
		inputSchema: {
			type: "object",
			properties: serviceIdProps(),
			required: ["serviceType", "serviceId"],
		},
		run: async (caller, args) => {
			const { serviceType, id, input } = serviceArgs(args);
			await routerFor(caller, serviceType).stop?.(input);
			return { serviceType, serviceId: id, status: "stopped" };
		},
	},
	{
		name: "restart_service",
		description:
			"Restart without a rebuild. Applications are reloaded: the Swarm service is recreated from the current image with the current settings (use it after changing variables, mounts or resources that don't need a build). Databases are stopped and started. Compose restarts one service when composeServiceName is given, otherwise stops and starts the whole stack.",
		annotations: { destructiveHint: false, idempotentHint: true },
		needs: "deployment:create",
		inputSchema: {
			type: "object",
			properties: {
				...serviceIdProps(),
				composeServiceName: {
					type: "string",
					description:
						"Compose only: the service in the compose file to restart.",
				},
			},
			required: ["serviceType", "serviceId"],
		},
		run: async (caller, args) => {
			const { serviceType, id, input } = serviceArgs(args);
			if (serviceType === "compose") {
				const serviceName = opt(args.composeServiceName);
				if (serviceName) {
					await caller.compose.restartService({ composeId: id, serviceName });
					return { serviceType, serviceId: id, restarted: serviceName };
				}
				await caller.compose.stop({ composeId: id });
				await caller.compose.start({ composeId: id });
				return { serviceType, serviceId: id, restarted: "stack" };
			}
			const row = await readService(caller, serviceType, id);
			await routerFor(caller, serviceType).reload?.({
				...input,
				appName: row.appName,
			});
			return {
				serviceType,
				serviceId: id,
				restarted: serviceType === "application" ? "reloaded" : "restarted",
			};
		},
	},
	{
		name: "get_build_settings",
		description:
			"How an application is built: build type (dockerfile, railpack, nixpacks, heroku_buildpacks, paketo_buildpacks, static), Dockerfile path, build context, build stage, publish directory and the source folder the build runs in.",
		annotations: { readOnlyHint: true },
		needs: "service:read",
		inputSchema: {
			type: "object",
			properties: { applicationId: { type: "string" } },
			required: ["applicationId"],
		},
		run: async (caller, args) =>
			buildSettingsOf(
				(await caller.application.one({
					applicationId: req(args.applicationId, "applicationId"),
				})) as Row,
			),
	},
	{
		name: "set_build_settings",
		description:
			"Change how an application is built. Fields you omit keep their value; fields that don't apply to the chosen build type are cleared, like the Build tab does. Takes effect on the next deploy_application. The folder the build runs in is the source's buildPath (set_service_source).",
		annotations: { destructiveHint: false, idempotentHint: true },
		needs: "service:create",
		inputSchema: {
			type: "object",
			properties: {
				applicationId: { type: "string" },
				buildType: { type: "string", enum: [...BUILD_TYPES] },
				dockerfile: {
					type: "string",
					description:
						"dockerfile only: path of the Dockerfile from the build folder, e.g. Dockerfile or docker/web.Dockerfile.",
				},
				dockerContextPath: {
					type: "string",
					description:
						"dockerfile only: build context relative to the repository root. Empty for the build folder.",
				},
				dockerBuildStage: {
					type: "string",
					description: "dockerfile only: the stage to build (--target).",
				},
				publishDirectory: {
					type: "string",
					description:
						"nixpacks only: folder of built static files to serve, e.g. dist.",
				},
				isStaticSpa: {
					type: "boolean",
					description:
						"static and nixpacks: serve index.html for unknown paths (single-page apps).",
				},
				herokuVersion: {
					type: "string",
					description: "heroku_buildpacks only: builder version, e.g. 24.",
				},
				railpackVersion: {
					type: "string",
					description: "railpack only: Railpack version.",
				},
			},
			required: ["applicationId"],
		},
		run: (caller, args) =>
			saveBuildSettings(
				caller,
				req(args.applicationId, "applicationId"),
				args,
			).then((settings) => ({
				...settings,
				hint: "Deploy with deploy_application to build with these settings.",
			})),
	},
	{
		name: "get_build_variables",
		description:
			"An application's build-time variables: build args (passed as --build-arg, e.g. NEXT_PUBLIC_* values baked into a bundle) and build secrets (mounted only during the build). Separate from runtime variables. Values come back masked as NAME=••••; ${{secret.NAME}} references stay visible.",
		annotations: { readOnlyHint: true },
		needs: "service:read",
		inputSchema: {
			type: "object",
			properties: { applicationId: { type: "string" } },
			required: ["applicationId"],
		},
		run: async (caller, args) => {
			const app = (await caller.application.one({
				applicationId: req(args.applicationId, "applicationId"),
			})) as Row;
			return {
				applicationId: app.applicationId,
				buildType: app.buildType,
				buildArgs: masked(app.buildArgs),
				buildSecrets: masked(app.buildSecrets),
				hint: "To keep a value when writing a block back with set_build_variables, leave its line as NAME=•••• exactly.",
			};
		},
	},
	{
		name: "set_build_variables",
		description:
			"Replace an application's build args and/or build secrets (KEY=value per line). Build args are visible in the image history, so put tokens in buildSecrets; prefer ${{secret.NAME}} references to literal values. A line left as NAME=•••• keeps its stored value. Runtime variables are untouched. Values are never echoed back. Takes effect on the next deploy_application.",
		annotations: { destructiveHint: true, idempotentHint: true },
		needs: "envVars:write",
		inputSchema: {
			type: "object",
			properties: {
				applicationId: { type: "string" },
				buildArgs: {
					type: "string",
					description:
						"The whole build-args block. Omit to leave build args as they are.",
				},
				buildSecrets: {
					type: "string",
					description:
						"The whole build-secrets block. Omit to leave build secrets as they are.",
				},
			},
			required: ["applicationId"],
		},
		run: async (caller, args) => {
			const applicationId = req(args.applicationId, "applicationId");
			const buildArgs = optAllowEmpty(args.buildArgs);
			const buildSecrets = optAllowEmpty(args.buildSecrets);
			if (buildArgs === undefined && buildSecrets === undefined) {
				throw new Error("Pass buildArgs, buildSecrets or both");
			}
			// What comes back is masked; writing masked lines back keeps the
			// stored values (the service restores them), so runtime variables
			// and the untouched block survive without ever being read here.
			const current = (await caller.application.one({ applicationId })) as Row;
			await caller.application.saveEnvironment({
				applicationId,
				env: (current.env as string | null) ?? "",
				buildArgs: buildArgs ?? (current.buildArgs as string | null) ?? "",
				buildSecrets:
					buildSecrets ?? (current.buildSecrets as string | null) ?? "",
				createEnvFile: (current.createEnvFile as boolean | null) ?? true,
			});
			return {
				applicationId,
				saved: true,
				buildArgs: variableNames(buildArgs ?? current.buildArgs),
				buildSecrets: variableNames(buildSecrets ?? current.buildSecrets),
				hint: "Deploy with deploy_application to build with them.",
			};
		},
	},
	{
		name: "get_service_source",
		description:
			"Where an application or compose stack gets its code: provider (github, gitlab, bitbucket, gitea, git, docker, raw), connected account, repository, branch, build folder, watch paths, auto-deploy, plus its name and description.",
		annotations: { readOnlyHint: true },
		needs: "service:read",
		inputSchema: {
			type: "object",
			properties: serviceIdProps(APP_OR_COMPOSE),
			required: ["serviceType", "serviceId"],
		},
		run: async (caller, args) => {
			const serviceType = oneOf(
				args.serviceType,
				"serviceType",
				APP_OR_COMPOSE,
			);
			const id = req(args.serviceId, "serviceId");
			return sourceOf(serviceType, await readService(caller, serviceType, id));
		},
	},
	{
		name: "set_service_source",
		description:
			"Change an application's or compose stack's source and general settings: branch, repository, connected account, build folder, watch paths, trigger, auto-deploy on push, name and description. Only the fields you pass change. To switch provider, pass provider plus providerId, owner, repository and branch (find them with list_git_providers and list_git_repositories). Takes effect on the next deploy.",
		annotations: { destructiveHint: false, idempotentHint: true },
		needs: "service:create",
		inputSchema: {
			type: "object",
			properties: {
				...serviceIdProps(APP_OR_COMPOSE),
				name: { type: "string", description: "Display name." },
				description: { type: "string" },
				autoDeploy: {
					type: "boolean",
					description: "Deploy automatically when the branch changes.",
				},
				...SOURCE_PROPERTIES,
			},
			required: ["serviceType", "serviceId"],
		},
		run: (caller, args) =>
			saveSource(
				caller,
				oneOf(args.serviceType, "serviceType", APP_OR_COMPOSE),
				req(args.serviceId, "serviceId"),
				args,
			),
	},
	{
		name: "get_compose_settings",
		description:
			"A compose stack's compose file path, type (docker-compose or stack), source, its environment variables (masked as NAME=••••) and, for a raw stack, the compose file itself with credentials masked.",
		annotations: { readOnlyHint: true },
		needs: "service:read",
		inputSchema: {
			type: "object",
			properties: { composeId: { type: "string" } },
			required: ["composeId"],
		},
		run: async (caller, args) => {
			const row = (await caller.compose.one({
				composeId: req(args.composeId, "composeId"),
			})) as Row;
			return {
				composeId: row.composeId,
				name: row.name,
				composePath: row.composePath,
				composeType: row.composeType,
				sourceType: row.sourceType,
				command: row.command || null,
				env: masked(row.env),
				createEnvFile: row.createEnvFile,
				...(row.sourceType === "raw"
					? {
							composeFile: redactText(String(row.composeFile ?? "")),
							composeFileNote:
								"Credentials in the file are shown as ••••. Don't write the masked text back; pass real values or ${{secret.NAME}} references.",
						}
					: {}),
			};
		},
	},
	{
		name: "set_compose_settings",
		description:
			"Change a compose stack's compose file path (in the repository), type (docker-compose or stack for Swarm), the compose file itself (raw stacks), and/or its environment variables. env replaces the whole block; a line left as NAME=•••• keeps its stored value. Takes effect on the next deploy_compose.",
		annotations: { destructiveHint: true, idempotentHint: true },
		needs: "service:create",
		inputSchema: {
			type: "object",
			properties: {
				composeId: { type: "string" },
				composePath: {
					type: "string",
					description:
						"Path of the compose file in the repository, e.g. ./docker-compose.prod.yml.",
				},
				composeType: { type: "string", enum: ["docker-compose", "stack"] },
				composeFile: {
					type: "string",
					description: "The whole compose file, for a raw stack.",
				},
				env: {
					type: "string",
					description:
						"The whole KEY=value block for the stack. Needs the variables write right.",
				},
				createEnvFile: {
					type: "boolean",
					description:
						"Write the variables to a .env file next to the compose file.",
				},
			},
			required: ["composeId"],
		},
		run: async (caller, args) => {
			const composeId = req(args.composeId, "composeId");
			const composeFile = optAllowEmpty(args.composeFile);
			if (composeFile?.includes(MASK)) {
				throw new Error(
					"The compose file contains a mask (••••), not a real value. Use the real value or a ${{secret.NAME}} reference.",
				);
			}
			const settings = defined({
				composePath: opt(args.composePath),
				composeType: args.composeType
					? oneOf(args.composeType, "composeType", [
							"docker-compose",
							"stack",
						] as const)
					: undefined,
				composeFile,
			});
			const env = optAllowEmpty(args.env);
			const createEnvFile = optBool(args.createEnvFile);
			if (
				!Object.keys(settings).length &&
				env === undefined &&
				createEnvFile === undefined
			) {
				throw new Error(
					"Pass at least one of composePath, composeType, composeFile, env, createEnvFile",
				);
			}
			if (Object.keys(settings).length) {
				await caller.compose.update({ composeId, ...settings });
			}
			if (env !== undefined || createEnvFile !== undefined) {
				const current =
					env === undefined
						? ((await caller.compose.one({ composeId })) as Row)
						: null;
				await caller.compose.saveEnvironment({
					composeId,
					env: env ?? (current?.env as string | null) ?? "",
					...(createEnvFile !== undefined ? { createEnvFile } : {}),
				});
			}
			return {
				composeId,
				saved: [
					...Object.keys(settings),
					...(env !== undefined ? ["env"] : []),
					...(createEnvFile !== undefined ? ["createEnvFile"] : []),
				],
				...(env !== undefined ? { envNames: variableNames(env) } : {}),
				hint: "Deploy with deploy_compose to apply.",
			};
		},
	},
	{
		name: "get_resources",
		description:
			"Memory and CPU limits and reservations, replica count, Swarm health check and restart policy of an application or database. Compose stacks set these in their compose file instead.",
		annotations: { readOnlyHint: true },
		needs: "service:read",
		inputSchema: {
			type: "object",
			properties: serviceIdProps(APP_OR_DATABASE),
			required: ["serviceType", "serviceId"],
		},
		run: async (caller, args) => {
			const serviceType = oneOf(
				args.serviceType,
				"serviceType",
				APP_OR_DATABASE,
			);
			const id = req(args.serviceId, "serviceId");
			return resourcesOf(
				serviceType,
				await readService(caller, serviceType, id),
			);
		},
	},
	{
		name: "set_resources",
		description:
			"Set memory/CPU limits and reservations, replicas and the Swarm health check of an application or database. Only fields you pass change; 0 removes a limit. Applied on the next deploy or restart_service; for an immediate replica change of an app use scale_app.",
		annotations: { destructiveHint: false, idempotentHint: true },
		needs: "service:create",
		inputSchema: {
			type: "object",
			properties: {
				...serviceIdProps(APP_OR_DATABASE),
				memoryLimitMb: {
					type: "number",
					description:
						"Hard memory limit in MB; the container is killed above it. 0 removes the limit.",
				},
				memoryReservationMb: {
					type: "number",
					description:
						"Memory Swarm reserves on the node, in MB. 0 removes it.",
				},
				cpuLimit: {
					type: "number",
					description: "CPU limit in CPUs, e.g. 0.5 or 2. 0 removes it.",
				},
				cpuReservation: {
					type: "number",
					description: "CPUs Swarm reserves on the node. 0 removes it.",
				},
				replicas: {
					type: "number",
					description: "Number of containers to run.",
				},
				healthCheck: {
					type: "object",
					description:
						"Swarm health check. Pass command (run with a shell, e.g. 'curl -fs http://localhost:3000/health || exit 1') or test (Docker's array form), plus optional intervalSeconds, timeoutSeconds, startPeriodSeconds, retries.",
					properties: {
						command: { type: "string" },
						test: { type: "array", items: { type: "string" } },
						intervalSeconds: { type: "number" },
						timeoutSeconds: { type: "number" },
						startPeriodSeconds: { type: "number" },
						retries: { type: "number" },
					},
				},
				removeHealthCheck: {
					type: "boolean",
					description: "Remove the health check.",
				},
			},
			required: ["serviceType", "serviceId"],
		},
		run: async (caller, args) => {
			const serviceType = oneOf(
				args.serviceType,
				"serviceType",
				APP_OR_DATABASE,
			);
			const id = req(args.serviceId, "serviceId");
			const replicas = optNum(args.replicas, "replicas");
			if (
				replicas !== undefined &&
				(replicas < 0 || !Number.isInteger(replicas))
			) {
				throw new Error("`replicas` must be a whole number, 0 or more");
			}
			const changes = defined({
				memoryLimit: resourceValue(args.memoryLimitMb, "memoryLimitMb", MB),
				memoryReservation: resourceValue(
					args.memoryReservationMb,
					"memoryReservationMb",
					MB,
				),
				cpuLimit: resourceValue(args.cpuLimit, "cpuLimit", NANO),
				cpuReservation: resourceValue(
					args.cpuReservation,
					"cpuReservation",
					NANO,
				),
				replicas,
				healthCheckSwarm:
					args.removeHealthCheck === true
						? null
						: args.healthCheck === undefined
							? undefined
							: healthCheckInput(args.healthCheck),
			});
			if (!Object.keys(changes).length) {
				throw new Error(
					"Pass at least one of memoryLimitMb, memoryReservationMb, cpuLimit, cpuReservation, replicas, healthCheck, removeHealthCheck",
				);
			}
			await routerFor(caller, serviceType).update?.({
				[ID_KEY[serviceType]]: id,
				...changes,
			});
			return {
				...resourcesOf(serviceType, await readService(caller, serviceType, id)),
				hint: "Applied on the next deploy or restart_service.",
			};
		},
	},
];
