import {
	type Caller,
	DATABASE_TYPES,
	type DatabaseType,
	defined,
	ID_KEY,
	oneOf,
	opt,
	optBool,
	optNum,
	req,
	routerFor,
	SERVICE_TYPES,
	serviceArgs,
	serviceTypeSchema,
} from "./args";
import {
	BUILD_TYPES,
	SOURCE_PROPERTIES,
	saveBuildSettings,
	saveSource,
} from "./service-tools";
import { toolErrorMessage } from "./tool-errors";
import type { McpTool } from "./tools";

type Row = Record<string, unknown>;

const GIT_PROVIDERS = ["github", "gitlab", "bitbucket", "gitea"] as const;
type GitProvider = (typeof GIT_PROVIDERS)[number];

const providerArgs = {
	provider: { type: "string", enum: [...GIT_PROVIDERS] },
	providerId: {
		type: "string",
		description: "providerId from list_git_providers.",
	},
} as const;

const MAX_REPOSITORIES = 200;

const listRepositories = async (
	caller: Caller,
	provider: GitProvider,
	providerId: string,
): Promise<Row[]> => {
	switch (provider) {
		case "github": {
			const repos = (await caller.github.getGithubRepositories({
				githubId: providerId,
			})) as unknown as Row[];
			return repos.map((repo) => ({
				owner: (repo.owner as Row | undefined)?.login,
				repository: repo.name,
				defaultBranch: repo.default_branch,
				private: repo.private,
			}));
		}
		case "gitlab": {
			const repos = (await caller.gitlab.getGitlabRepositories({
				gitlabId: providerId,
			})) as unknown as Row[];
			return repos.map((repo) => ({
				owner: (repo.owner as Row | undefined)?.username,
				repository: repo.name,
				gitlabProjectId: repo.id,
				gitlabPathNamespace: repo.url,
			}));
		}
		case "gitea": {
			const repos = (await caller.gitea.getGiteaRepositories({
				giteaId: providerId,
			})) as unknown as Row[];
			return repos.map((repo) => ({
				owner: (repo.owner as Row | undefined)?.username,
				repository: repo.name,
			}));
		}
		case "bitbucket": {
			const repos = (await caller.bitbucket.getBitbucketRepositories({
				bitbucketId: providerId,
			})) as unknown as Row[];
			return repos.map((repo) => ({
				owner: (repo.owner as Row | undefined)?.username,
				repository: repo.name,
				bitbucketRepositorySlug: repo.slug,
			}));
		}
	}
};

const listBranches = async (
	caller: Caller,
	provider: GitProvider,
	providerId: string,
	owner: string,
	repo: string,
	gitlabProjectId?: number,
) => {
	const branches = (await {
		github: () =>
			caller.github.getGithubBranches({ owner, repo, githubId: providerId }),
		gitlab: () =>
			caller.gitlab.getGitlabBranches({
				id: gitlabProjectId,
				owner,
				repo,
				gitlabId: providerId,
			}),
		gitea: () =>
			caller.gitea.getGiteaBranches({
				owner,
				repositoryName: repo,
				giteaId: providerId,
			}),
		bitbucket: () =>
			caller.bitbucket.getBitbucketBranches({
				owner,
				repo,
				bitbucketId: providerId,
			}),
	}[provider]()) as unknown as { name?: string }[];
	return (branches ?? []).map((branch) => branch.name).filter(Boolean);
};

const domainOf = (row: Row) => ({
	domainId: row.domainId,
	host: row.host,
	path: row.path ?? "/",
	port: row.port ?? null,
	https: row.https,
	certificateType: row.certificateType,
	customCertResolver: row.customCertResolver || null,
	serviceName: row.serviceName ?? null,
	internalPath: row.internalPath ?? "/",
	stripPath: row.stripPath ?? false,
	enabled: row.enabled ?? true,
	url: `${row.https ? "https" : "http"}://${row.host}${row.path && row.path !== "/" ? row.path : ""}`,
});

const mountOf = (row: Row) => ({
	mountId: row.mountId,
	type: row.type,
	mountPath: row.mountPath,
	hostPath: row.hostPath ?? null,
	volumeName: row.volumeName ?? null,
	filePath: row.filePath ?? null,
	// File contents can hold credentials, so they stay out of tool output.
	hasContent: typeof row.content === "string" && row.content.length > 0,
});

const DATABASE_PORT: Record<DatabaseType, number> = {
	postgres: 5432,
	mysql: 3306,
	mariadb: 3306,
	mongo: 27017,
	redis: 6379,
};

const DEFAULT_USER: Partial<Record<DatabaseType, string>> = {
	postgres: "postgres",
	mysql: "mysql",
	mariadb: "mariadb",
	mongo: "mongo",
};

const URL_SCHEME: Record<DatabaseType, string> = {
	postgres: "postgresql",
	mysql: "mysql",
	mariadb: "mysql",
	mongo: "mongodb",
	redis: "redis",
};

/**
 * Connection details without the password. The URL template references a
 * vault secret, which is how an agent wires a database into an app without
 * ever holding the credential.
 */
const databaseOf = (engine: DatabaseType, row: Row) => {
	const host = row.appName as string;
	const port = DATABASE_PORT[engine];
	const user = (row.databaseUser as string | undefined) ?? DEFAULT_USER[engine];
	const database = row.databaseName as string | undefined;
	const auth = user ? `${user}:\${{secret.NAME}}@` : ":${{secret.NAME}}@";
	const server = row.server as Row | null | undefined;
	return {
		engine,
		databaseId: row[ID_KEY[engine]],
		name: row.name,
		appName: row.appName,
		dockerImage: row.dockerImage,
		status: row.applicationStatus,
		internal: { host, port, user: user ?? null, database: database ?? null },
		externalPort: row.externalPort ?? null,
		server: server
			? {
					serverId: server.serverId,
					name: server.name,
					ipAddress: server.ipAddress,
				}
			: null,
		password:
			"Not returned. Store it in the vault (create_secret) and reference it as ${{secret.NAME}}.",
		urlTemplate: `${URL_SCHEME[engine]}://${auth}${host}:${port}${database ? `/${database}` : ""}`,
	};
};

const SERVICE_CREATE_PROPS = {
	environmentId: {
		type: "string",
		description: "Environment to create it in, from list_projects.",
	},
	name: { type: "string", description: "Display name." },
	appName: {
		type: "string",
		description:
			"Docker service name (lowercase, digits, dashes). Generated from name when omitted.",
	},
	description: { type: "string" },
	serverId: {
		type: "string",
		description:
			"Server to run it on, from list_servers. Omit for the default.",
	},
} as const;

const createCommon = (args: Record<string, unknown>) =>
	defined({
		name: req(args.name, "name"),
		appName: opt(args.appName),
		description: opt(args.description),
		environmentId: req(args.environmentId, "environmentId"),
		serverId: opt(args.serverId),
	});

const SOURCE_KEYS = Object.keys(SOURCE_PROPERTIES);
const BUILD_KEYS = [
	"buildType",
	"dockerfile",
	"dockerContextPath",
	"dockerBuildStage",
	"publishDirectory",
	"isStaticSpa",
];

/** The create call already set the name and description. */
const sourceOnly = (args: Record<string, unknown>) => ({
	...args,
	name: undefined,
	description: undefined,
});

/** A follow-up step failing must still hand back the id of what was created. */
const step = async <T>(run: () => Promise<T>) => {
	try {
		return { ok: true as const, value: await run() };
	} catch (error) {
		return { ok: false as const, error: toolErrorMessage(error) };
	}
};

export const RESOURCE_TOOLS: McpTool[] = [
	{
		name: "list_git_providers",
		description:
			"Git accounts connected to Dokploy that you may deploy from (GitHub Apps, GitLab, Bitbucket, Gitea), with the providerId the create and source tools take. Start here before list_git_repositories.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => {
			const rows = (await caller.gitProvider.getAll()) as unknown as Row[];
			return rows.map((row) => {
				const github = row.github as Row | null;
				const gitlab = row.gitlab as Row | null;
				const bitbucket = row.bitbucket as Row | null;
				const gitea = row.gitea as Row | null;
				const detail = github ?? gitlab ?? bitbucket ?? gitea;
				return {
					provider: row.providerType,
					providerId:
						github?.githubId ??
						gitlab?.gitlabId ??
						bitbucket?.bitbucketId ??
						gitea?.giteaId ??
						null,
					name: row.name,
					url:
						github?.githubUrl ??
						gitlab?.gitlabUrl ??
						gitea?.giteaUrl ??
						(bitbucket ? "https://bitbucket.org" : null),
					ready: bitbucket ? true : !!detail?.isConfigured,
					sharedWithOrganization: row.sharedWithOrganization ?? false,
				};
			});
		},
	},
	{
		name: "list_git_repositories",
		description:
			"Repositories one connected git account can read, with the owner and repository values create_application, create_compose and set_service_source take (and gitlabProjectId for GitLab).",
		annotations: { readOnlyHint: true },
		needs: "gitProviders:read",
		inputSchema: {
			type: "object",
			properties: {
				...providerArgs,
				query: {
					type: "string",
					description: "Only repositories whose owner/name contains this.",
				},
			},
			required: ["provider", "providerId"],
		},
		run: async (caller, args) => {
			const provider = oneOf(args.provider, "provider", GIT_PROVIDERS);
			const q = opt(args.query)?.toLowerCase();
			const repos = (
				await listRepositories(
					caller,
					provider,
					req(args.providerId, "providerId"),
				)
			).filter(
				(repo) =>
					!q || `${repo.owner}/${repo.repository}`.toLowerCase().includes(q),
			);
			return {
				repositories: repos.slice(0, MAX_REPOSITORIES),
				...(repos.length > MAX_REPOSITORIES
					? {
							truncated: `${repos.length - MAX_REPOSITORIES} more; narrow with query.`,
						}
					: {}),
			};
		},
	},
	{
		name: "list_git_branches",
		description:
			"Branches of a repository on a connected git account, to pick the branch for a new service or set_service_source.",
		annotations: { readOnlyHint: true },
		needs: "gitProviders:read",
		inputSchema: {
			type: "object",
			properties: {
				...providerArgs,
				owner: { type: "string" },
				repository: { type: "string" },
				gitlabProjectId: {
					type: "number",
					description: "GitLab only, from list_git_repositories.",
				},
			},
			required: ["provider", "providerId", "owner", "repository"],
		},
		run: async (caller, args) => ({
			branches: await listBranches(
				caller,
				oneOf(args.provider, "provider", GIT_PROVIDERS),
				req(args.providerId, "providerId"),
				req(args.owner, "owner"),
				req(args.repository, "repository"),
				optNum(args.gitlabProjectId, "gitlabProjectId"),
			),
		}),
	},
	{
		name: "create_project",
		description:
			"Create a project. It comes with a production environment, whose id is returned; create services in it with create_application, create_compose or create_database.",
		annotations: { destructiveHint: false, idempotentHint: false },
		needs: "project:create",
		inputSchema: {
			type: "object",
			properties: {
				name: { type: "string" },
				description: { type: "string" },
			},
			required: ["name"],
		},
		run: async (caller, args) => {
			const created = (await caller.project.create({
				name: req(args.name, "name"),
				description: opt(args.description) ?? null,
			})) as { project: Row; environment?: Row | null };
			return {
				projectId: created.project.projectId,
				name: created.project.name,
				environmentId: created.environment?.environmentId ?? null,
				environmentName: created.environment?.name ?? null,
			};
		},
	},
	{
		name: "delete_project",
		description:
			"Delete a project with every environment and service in it. Containers are removed. This can't be undone.",
		annotations: { destructiveHint: true, idempotentHint: true },
		needs: "project:delete",
		inputSchema: {
			type: "object",
			properties: { projectId: { type: "string" } },
			required: ["projectId"],
		},
		run: async (caller, args) => {
			const projectId = req(args.projectId, "projectId");
			await caller.project.remove({ projectId });
			return { projectId, deleted: true };
		},
	},
	{
		name: "create_environment",
		description:
			"Add an environment (e.g. staging or preview) to a project. The name production is taken by the default one.",
		annotations: { destructiveHint: false, idempotentHint: false },
		needs: "environment:create",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string" },
				name: { type: "string" },
				description: { type: "string" },
			},
			required: ["projectId", "name"],
		},
		run: async (caller, args) => {
			const environment = (await caller.environment.create({
				projectId: req(args.projectId, "projectId"),
				name: req(args.name, "name"),
				description: opt(args.description),
			})) as Row;
			return {
				environmentId: environment.environmentId,
				name: environment.name,
				projectId: environment.projectId,
			};
		},
	},
	{
		name: "delete_environment",
		description:
			"Delete an environment and every service in it. The project's default environment can't be deleted. This can't be undone.",
		annotations: { destructiveHint: true, idempotentHint: true },
		needs: "environment:delete",
		inputSchema: {
			type: "object",
			properties: { environmentId: { type: "string" } },
			required: ["environmentId"],
		},
		run: async (caller, args) => {
			const environmentId = req(args.environmentId, "environmentId");
			await caller.environment.remove({ environmentId });
			return { environmentId, deleted: true };
		},
	},
	{
		name: "create_application",
		description:
			"Create an application in an environment, optionally with its source (a repository on a connected git account, any git URL, or a docker image) and build type in the same call. It is not deployed: set variables, add a domain, then deploy_application. If a follow-up step is refused, the application still exists and its id is returned with the error.",
		annotations: { destructiveHint: false, idempotentHint: false },
		needs: "service:create",
		inputSchema: {
			type: "object",
			properties: {
				...SERVICE_CREATE_PROPS,
				...SOURCE_PROPERTIES,
				buildType: { type: "string", enum: [...BUILD_TYPES] },
				dockerfile: {
					type: "string",
					description: "dockerfile builds: path of the Dockerfile.",
				},
				dockerContextPath: {
					type: "string",
					description: "dockerfile builds: build context.",
				},
				dockerBuildStage: {
					type: "string",
					description: "dockerfile builds: stage to build.",
				},
				publishDirectory: {
					type: "string",
					description: "nixpacks: folder of built static files.",
				},
			},
			required: ["environmentId", "name"],
		},
		run: async (caller, args) => {
			const created = await caller.application.create(
				createCommon(args) as never,
			);
			const applicationId = created.applicationId;
			const result: Row = { applicationId };
			if (SOURCE_KEYS.some((key) => args[key] !== undefined)) {
				const source = await step(() =>
					saveSource(caller, "application", applicationId, sourceOnly(args)),
				);
				result[source.ok ? "source" : "sourceError"] = source.ok
					? source.value
					: source.error;
			}
			if (BUILD_KEYS.some((key) => args[key] !== undefined)) {
				const build = await step(() =>
					saveBuildSettings(caller, applicationId, args),
				);
				result[build.ok ? "build" : "buildError"] = build.ok
					? build.value
					: build.error;
			}
			return {
				...result,
				hint: "Next: set_environment_variables / set_build_variables, add_domain, then deploy_application.",
			};
		},
	},
	{
		name: "create_compose",
		description:
			"Create a compose stack in an environment: from a repository on a connected git account (pass provider, providerId, owner, repository, branch and composePath) or from a compose file you pass (composeFile, a raw stack). It is not deployed: set variables, add domains, then deploy_compose. If a follow-up step is refused, the stack still exists and its id is returned with the error.",
		annotations: { destructiveHint: false, idempotentHint: false },
		needs: "service:create",
		inputSchema: {
			type: "object",
			properties: {
				...SERVICE_CREATE_PROPS,
				composeType: {
					type: "string",
					enum: ["docker-compose", "stack"],
					description: "stack deploys to Swarm with docker stack deploy.",
				},
				composeFile: {
					type: "string",
					description: "The compose file itself, for a raw stack.",
				},
				composePath: {
					type: "string",
					description:
						"Path of the compose file in the repository. Defaults to ./docker-compose.yml.",
				},
				...SOURCE_PROPERTIES,
			},
			required: ["environmentId", "name"],
		},
		run: async (caller, args) => {
			const composeFile = opt(args.composeFile);
			const created = (await caller.compose.create({
				...createCommon(args),
				description: opt(args.description) ?? "",
				composeType: args.composeType
					? oneOf(args.composeType, "composeType", [
							"docker-compose",
							"stack",
						] as const)
					: undefined,
				...(composeFile ? { composeFile, sourceType: "raw" as const } : {}),
			} as never)) as Row;
			const composeId = created.composeId as string;
			const result: Row = { composeId, appName: created.appName };
			const composePath = opt(args.composePath);
			if (composePath) {
				const path = await step(() =>
					caller.compose.update({ composeId, composePath }),
				);
				if (!path.ok) result.composePathError = path.error;
			}
			if (!composeFile && SOURCE_KEYS.some((key) => args[key] !== undefined)) {
				const source = await step(() =>
					saveSource(caller, "compose", composeId, sourceOnly(args)),
				);
				result[source.ok ? "source" : "sourceError"] = source.ok
					? source.value
					: source.error;
			}
			return {
				...result,
				hint: "Next: set_compose_settings for variables, add_domain with serviceName, then deploy_compose.",
			};
		},
	},
	{
		name: "delete_service",
		description:
			"Delete an application, compose stack or database, with its containers, domains and deployments. Database data volumes go with it; compose volumes only with deleteVolumes. This can't be undone.",
		annotations: { destructiveHint: true, idempotentHint: true },
		needs: "service:delete",
		inputSchema: {
			type: "object",
			properties: {
				serviceType: serviceTypeSchema(),
				serviceId: { type: "string" },
				deleteVolumes: {
					type: "boolean",
					description: "Compose only: also delete the stack's named volumes.",
				},
			},
			required: ["serviceType", "serviceId"],
		},
		run: async (caller, args) => {
			const { serviceType, id, input } = serviceArgs(args);
			if (serviceType === "application") {
				await caller.application.delete({ applicationId: id });
			} else if (serviceType === "compose") {
				await caller.compose.delete({
					composeId: id,
					deleteVolumes: optBool(args.deleteVolumes) ?? false,
				});
			} else {
				await routerFor(caller, serviceType).remove?.(input);
			}
			return { serviceType, serviceId: id, deleted: true };
		},
	},
	{
		name: "list_domains",
		description:
			"Domains routed to an application or compose stack, with domainId, host, path, port, HTTPS and certificate type. Use the domainId with update_domain, delete_domain, get_domain_dns and set_domain_dns.",
		annotations: { readOnlyHint: true },
		needs: "domain:read",
		inputSchema: {
			type: "object",
			properties: {
				serviceType: serviceTypeSchema(["application", "compose"]),
				serviceId: { type: "string" },
			},
			required: ["serviceType", "serviceId"],
		},
		run: async (caller, args) => {
			const serviceType = oneOf(args.serviceType, "serviceType", [
				"application",
				"compose",
			] as const);
			const id = req(args.serviceId, "serviceId");
			const rows =
				serviceType === "compose"
					? await caller.domain.byComposeId({ composeId: id })
					: await caller.domain.byApplicationId({ applicationId: id });
			return (rows as unknown as Row[]).map(domainOf);
		},
	},
	{
		name: "update_domain",
		description:
			"Change a domain: host, path, container port, HTTPS and certificate (letsencrypt, none, or custom with a cert resolver), compose service, internal path, strip path, or turn it off. Only the fields you pass change. Applications pick it up at once; compose stacks on the next deploy_compose. createDnsRecord also points the host's DNS at the service through the connected Cloudflare account.",
		annotations: { destructiveHint: false, idempotentHint: true },
		needs: "domain:create",
		inputSchema: {
			type: "object",
			properties: {
				domainId: { type: "string", description: "From list_domains." },
				host: { type: "string" },
				path: { type: "string", description: "Public path prefix, e.g. /api." },
				port: {
					type: "number",
					description: "Port the container listens on.",
				},
				https: { type: "boolean" },
				certificateType: {
					type: "string",
					enum: ["letsencrypt", "none", "custom"],
					description:
						"Defaults to letsencrypt when https is on and none when off.",
				},
				customCertResolver: {
					type: "string",
					description: "certificateType custom: the Traefik cert resolver.",
				},
				serviceName: {
					type: "string",
					description: "Compose only: the service in the compose file.",
				},
				internalPath: {
					type: "string",
					description: "Path the request is forwarded to inside the container.",
				},
				stripPath: {
					type: "boolean",
					description: "Remove the path prefix before forwarding.",
				},
				enabled: { type: "boolean", description: "false stops routing it." },
				createDnsRecord: {
					type: "boolean",
					description:
						"Also create the DNS record through Dokploy's Cloudflare connection.",
				},
			},
			required: ["domainId"],
		},
		run: async (caller, args) => {
			const domainId = req(args.domainId, "domainId");
			const current = (await caller.domain.one({ domainId })) as Row;
			const https = optBool(args.https) ?? (current.https as boolean);
			const certificateType = args.certificateType
				? oneOf(args.certificateType, "certificateType", [
						"letsencrypt",
						"none",
						"custom",
					] as const)
				: !https
					? "none"
					: current.certificateType === "none" || !current.certificateType
						? "letsencrypt"
						: (current.certificateType as "letsencrypt" | "custom");
			const updated = (await caller.domain.update({
				domainId,
				host: opt(args.host) ?? (current.host as string),
				path: opt(args.path) ?? (current.path as string | null),
				port: optNum(args.port, "port") ?? (current.port as number | null),
				customEntrypoint: current.customEntrypoint as string | null,
				https,
				certificateType,
				customCertResolver:
					opt(args.customCertResolver) ??
					((current.customCertResolver as string | null) || ""),
				serviceName:
					opt(args.serviceName) ?? (current.serviceName as string | null),
				domainType: current.domainType as "application",
				internalPath:
					opt(args.internalPath) ?? (current.internalPath as string | null),
				stripPath: optBool(args.stripPath) ?? (current.stripPath as boolean),
				middlewares: current.middlewares as string[] | null,
				forwardAuthEnabled: current.forwardAuthEnabled as boolean,
				enabled: optBool(args.enabled) ?? (current.enabled as boolean),
				...(args.createDnsRecord === true ? { createDnsRecord: true } : {}),
			} as never)) as Row;
			const domain = (await caller.domain.one({ domainId })) as Row;
			return {
				...domainOf(domain),
				...(updated.dnsRecord ? { dnsRecord: updated.dnsRecord } : {}),
				...(Array.isArray(updated.certificateConflicts) &&
				updated.certificateConflicts.length
					? { certificateConflicts: updated.certificateConflicts }
					: {}),
				...(domain.composeId
					? { hint: "Redeploy the stack with deploy_compose to apply it." }
					: {}),
			};
		},
	},
	{
		name: "delete_domain",
		description:
			"Stop routing a domain to its service and delete it. DNS records are left as they are.",
		annotations: { destructiveHint: true, idempotentHint: true },
		needs: "domain:delete",
		inputSchema: {
			type: "object",
			properties: {
				domainId: { type: "string", description: "From list_domains." },
			},
			required: ["domainId"],
		},
		run: async (caller, args) => {
			const domainId = req(args.domainId, "domainId");
			await caller.domain.delete({ domainId });
			return { domainId, deleted: true };
		},
	},
	{
		name: "get_domain_dns",
		description:
			"DNS state of a domain through Dokploy's connected Cloudflare account: the zone, the current record, where it should point and whether you may change it. Use before set_domain_dns.",
		annotations: { readOnlyHint: true },
		needs: "domain:read",
		inputSchema: {
			type: "object",
			properties: {
				domainId: { type: "string", description: "From list_domains." },
			},
			required: ["domainId"],
		},
		run: async (caller, args) => {
			const status = await caller.dnsSetup.domainStatus({
				domainId: req(args.domainId, "domainId"),
			});
			return (
				status ?? {
					managed: false,
					note: "No connected Cloudflare account covers this host's zone. A person has to add the record at the DNS host.",
				}
			);
		},
	},
	{
		name: "set_domain_dns",
		description:
			"Create the DNS record for a domain so its host points at the server the service runs on, through Dokploy's connected Cloudflare account (no token needed). An existing record pointing elsewhere is only replaced with overwrite: true.",
		annotations: { destructiveHint: false, idempotentHint: true },
		needs: "dnsProvider:create",
		inputSchema: {
			type: "object",
			properties: {
				domainId: { type: "string", description: "From list_domains." },
				overwrite: {
					type: "boolean",
					description:
						"Replace a record that points somewhere else. Needs the DNS update right.",
				},
				proxied: {
					type: "boolean",
					description: "Proxy through Cloudflare (orange cloud).",
				},
			},
			required: ["domainId"],
		},
		run: async (caller, args) =>
			caller.dnsSetup.fixDomain({
				domainId: req(args.domainId, "domainId"),
				...defined({
					overwrite: optBool(args.overwrite),
					proxied: optBool(args.proxied),
				}),
			}),
	},
	{
		name: "create_database",
		description:
			"Create a Postgres, MySQL, MariaDB, Mongo or Redis database in an environment, optionally from a custom image (e.g. postgis/postgis:16-3.4 or pgvector/pgvector:pg17), with a data volume, and deploy it. The password is never returned: pass databasePassword yourself and store the same value with create_secret if an app needs it, or leave it out to have one generated that only the dashboard shows.",
		annotations: { destructiveHint: false, idempotentHint: false },
		needs: "service:create",
		inputSchema: {
			type: "object",
			properties: {
				engine: { type: "string", enum: [...DATABASE_TYPES] },
				...SERVICE_CREATE_PROPS,
				dockerImage: {
					type: "string",
					description:
						"Image to run. Defaults to the organization's default for the engine.",
				},
				databaseName: {
					type: "string",
					description: "postgres, mysql, mariadb: database to create.",
				},
				databaseUser: {
					type: "string",
					description: "postgres, mysql, mariadb, mongo: user to create.",
				},
				databasePassword: {
					type: "string",
					description:
						"Password for the user. Generated when omitted. Never returned.",
				},
				databaseRootPassword: {
					type: "string",
					description: "mysql, mariadb: root password. Generated when omitted.",
				},
				replicaSets: {
					type: "boolean",
					description: "mongo: start as a replica set.",
				},
				deploy: {
					type: "boolean",
					description: "Start it right away. Defaults to true.",
				},
			},
			required: ["engine", "environmentId", "name"],
		},
		run: async (caller, args) => {
			const engine = oneOf(args.engine, "engine", DATABASE_TYPES);
			const defaults = (await caller.platformDefaults
				.get()
				.catch(() => null)) as {
				databaseImages?: Partial<Record<DatabaseType, string>>;
			} | null;
			const input: Row = {
				...createCommon(args),
				...defined({
					dockerImage:
						opt(args.dockerImage) ?? defaults?.databaseImages?.[engine],
				}),
				databasePassword: opt(args.databasePassword) ?? "",
			};
			if (engine !== "redis") {
				input.databaseUser = opt(args.databaseUser) ?? DEFAULT_USER[engine];
			}
			if (engine === "postgres" || engine === "mysql" || engine === "mariadb") {
				input.databaseName = opt(args.databaseName) ?? engine;
			}
			if (engine === "mysql" || engine === "mariadb") {
				input.databaseRootPassword = opt(args.databaseRootPassword) ?? "";
			}
			if (engine === "mongo") {
				input.replicaSets = optBool(args.replicaSets) ?? false;
			}
			const router = routerFor(caller, engine);
			const created = (await router.create?.(input)) as Row;
			const id = created[ID_KEY[engine]] as string;
			const result: Row = {};
			if (args.deploy !== false) {
				const deployed = await step(
					() => router.deploy?.({ [ID_KEY[engine]]: id }) as Promise<unknown>,
				);
				result.deployed = deployed.ok;
				if (!deployed.ok) result.deployError = deployed.error;
			}
			const row = (await router.one?.({ [ID_KEY[engine]]: id })) as Row;
			return { ...databaseOf(engine, row), ...result };
		},
	},
	{
		name: "get_database",
		description:
			"A database's image, status, server and internal connection details (host, port, user, database) plus a connection URL template that references a vault secret for the password. The password itself is never returned.",
		annotations: { readOnlyHint: true },
		needs: "service:read",
		inputSchema: {
			type: "object",
			properties: {
				engine: { type: "string", enum: [...DATABASE_TYPES] },
				databaseId: {
					type: "string",
					description: "postgresId, mysqlId, ... from list_services.",
				},
			},
			required: ["engine", "databaseId"],
		},
		run: async (caller, args) => {
			const engine = oneOf(args.engine, "engine", DATABASE_TYPES);
			const id = req(args.databaseId, "databaseId");
			const row = (await routerFor(caller, engine).one?.({
				[ID_KEY[engine]]: id,
			})) as Row;
			return databaseOf(engine, row);
		},
	},
	{
		name: "list_mounts",
		description:
			"Volumes, bind mounts and file mounts of an application, compose stack or database. File mount contents aren't returned.",
		annotations: { readOnlyHint: true },
		needs: "volume:read",
		inputSchema: {
			type: "object",
			properties: {
				serviceType: serviceTypeSchema(),
				serviceId: { type: "string" },
			},
			required: ["serviceType", "serviceId"],
		},
		run: async (caller, args) => {
			const { serviceType, id } = serviceArgs(args);
			const rows = await caller.mounts.listByServiceId({
				serviceId: id,
				serviceType,
			});
			return (rows as unknown as Row[]).map(mountOf);
		},
	},
	{
		name: "add_mount",
		description:
			"Add a mount to an application, compose stack or database: a named Docker volume (volumeName), a bind mount of a host folder (hostPath; often limited to admins), or a file whose content Dokploy writes (content, filePath). Applied on the next deploy or restart_service.",
		annotations: { destructiveHint: false, idempotentHint: false },
		needs: "volume:create",
		inputSchema: {
			type: "object",
			properties: {
				serviceType: serviceTypeSchema(SERVICE_TYPES),
				serviceId: { type: "string" },
				type: { type: "string", enum: ["volume", "bind", "file"] },
				mountPath: {
					type: "string",
					description: "Path inside the container.",
				},
				volumeName: { type: "string", description: "volume: the volume name." },
				hostPath: { type: "string", description: "bind: the host folder." },
				content: { type: "string", description: "file: the file's content." },
				filePath: {
					type: "string",
					description: "file: file name under the service's files folder.",
				},
			},
			required: ["serviceType", "serviceId", "type", "mountPath"],
		},
		run: async (caller, args) => {
			const { serviceType, id } = serviceArgs(args);
			const type = oneOf(args.type, "type", [
				"volume",
				"bind",
				"file",
			] as const);
			const mount = (await caller.mounts.create({
				serviceId: id,
				serviceType,
				type,
				mountPath: req(args.mountPath, "mountPath"),
				...defined({
					volumeName:
						type === "volume" ? req(args.volumeName, "volumeName") : undefined,
					hostPath:
						type === "bind" ? req(args.hostPath, "hostPath") : undefined,
					content: type === "file" ? req(args.content, "content") : undefined,
					filePath: type === "file" ? opt(args.filePath) : undefined,
				}),
			})) as Row;
			return {
				...mountOf(mount),
				hint: "Applied on the next deploy or restart_service.",
			};
		},
	},
	{
		name: "remove_mount",
		description:
			"Remove a mount from its service. A named volume's data stays on the server; only the mount goes. Applied on the next deploy or restart_service.",
		annotations: { destructiveHint: true, idempotentHint: true },
		needs: "volume:delete",
		inputSchema: {
			type: "object",
			properties: {
				mountId: { type: "string", description: "From list_mounts." },
			},
			required: ["mountId"],
		},
		run: async (caller, args) => {
			const mountId = req(args.mountId, "mountId");
			await caller.mounts.remove({ mountId });
			return { mountId, removed: true };
		},
	},
];
