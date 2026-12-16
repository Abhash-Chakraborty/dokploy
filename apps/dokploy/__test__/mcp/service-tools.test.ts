import { MASK } from "@dokploy/server/services/abhash/agents/redact";
import { TRPCError } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";
import { toolErrorMessage } from "../../server/mcp/tool-errors";
import { TOOLS_BY_NAME } from "../../server/mcp/tools";

const run = (name: string, caller: unknown, args: Record<string, unknown>) => {
	const tool = TOOLS_BY_NAME.get(name);
	if (!tool) throw new Error(`no tool ${name}`);
	return tool.run(caller as never, args);
};

const NEW_TOOLS = {
	readOnly: [
		"get_service_server",
		"get_build_settings",
		"get_build_variables",
		"get_service_source",
		"get_compose_settings",
		"get_resources",
		"list_git_providers",
		"list_git_repositories",
		"list_git_branches",
		"list_domains",
		"get_domain_dns",
		"get_database",
		"list_mounts",
	],
	destructive: [
		"stop_service",
		"set_build_variables",
		"set_compose_settings",
		"delete_project",
		"delete_environment",
		"delete_service",
		"delete_domain",
		"remove_mount",
	],
	writes: [
		"start_service",
		"restart_service",
		"set_build_settings",
		"set_service_source",
		"set_resources",
		"create_project",
		"create_environment",
		"create_application",
		"create_compose",
		"update_domain",
		"set_domain_dns",
		"create_database",
		"add_mount",
	],
};

describe("deploy tools for coding agents", () => {
	it("registers every new tool with honest annotations", () => {
		for (const name of NEW_TOOLS.readOnly) {
			expect(TOOLS_BY_NAME.get(name)?.annotations?.readOnlyHint, name).toBe(
				true,
			);
		}
		for (const name of [...NEW_TOOLS.destructive, ...NEW_TOOLS.writes]) {
			const tool = TOOLS_BY_NAME.get(name);
			expect(tool, name).toBeDefined();
			expect(tool?.annotations?.readOnlyHint, name).toBeFalsy();
			expect(tool?.annotations?.destructiveHint, name).toBe(
				NEW_TOOLS.destructive.includes(name),
			);
		}
	});

	it("bakes build args in without echoing secret values", async () => {
		const one = vi.fn().mockResolvedValue({
			applicationId: "a",
			env: `DATABASE_URL=${MASK}`,
			buildArgs: `OLD=${MASK}`,
			buildSecrets: `NPM_TOKEN=${MASK}`,
			createEnvFile: false,
		});
		const saveEnvironment = vi.fn().mockResolvedValue(true);
		const result = await run(
			"set_build_variables",
			{ application: { one, saveEnvironment } },
			{
				applicationId: "a",
				buildArgs: "NEXT_PUBLIC_API=https://api.example.com",
				buildSecrets: `NPM_TOKEN=${MASK}\nSENTRY_TOKEN=s3cr3t-value`,
			},
		);
		expect(saveEnvironment).toHaveBeenCalledWith({
			applicationId: "a",
			env: `DATABASE_URL=${MASK}`,
			buildArgs: "NEXT_PUBLIC_API=https://api.example.com",
			buildSecrets: `NPM_TOKEN=${MASK}\nSENTRY_TOKEN=s3cr3t-value`,
			createEnvFile: false,
		});
		const text = JSON.stringify(result);
		expect(text).not.toContain("s3cr3t-value");
		expect(text).not.toContain("api.example.com");
		expect(result).toMatchObject({
			buildArgs: ["NEXT_PUBLIC_API"],
			buildSecrets: ["NPM_TOKEN", "SENTRY_TOKEN"],
		});
	});

	it("masks build variables on read even if a procedure returned values", async () => {
		const one = vi.fn().mockResolvedValue({
			applicationId: "a",
			buildArgs: "NEXT_PUBLIC_KEY=pk_live_123\nREF=${{secret.API}}",
			buildSecrets: "NPM_TOKEN=npm_abcdefghijklmnopqrstuvwxyz0123456789",
		});
		const result = (await run(
			"get_build_variables",
			{ application: { one } },
			{ applicationId: "a" },
		)) as Record<string, string>;
		expect(result.buildArgs).toBe(
			`NEXT_PUBLIC_KEY=${MASK}\nREF=\${{secret.API}}`,
		);
		expect(result.buildSecrets).toBe(`NPM_TOKEN=${MASK}`);
	});

	it("changes the branch through the provider's own save, keeping the rest", async () => {
		const current = {
			applicationId: "a",
			sourceType: "github",
			githubId: "gh-1",
			owner: "acme",
			repository: "web",
			branch: "main",
			buildPath: "/apps/web",
			triggerType: "tag",
			watchPaths: ["apps/web/**"],
			enableSubmodules: false,
		};
		const one = vi.fn().mockResolvedValue(current);
		const saveGithubProvider = vi.fn().mockResolvedValue(true);
		const update = vi.fn().mockResolvedValue(true);
		await run(
			"set_service_source",
			{ application: { one, saveGithubProvider, update } },
			{
				serviceType: "application",
				serviceId: "a",
				branch: "release",
				autoDeploy: false,
			},
		);
		expect(update).toHaveBeenCalledWith({
			applicationId: "a",
			autoDeploy: false,
		});
		expect(saveGithubProvider).toHaveBeenCalledWith({
			applicationId: "a",
			githubId: "gh-1",
			owner: "acme",
			repository: "web",
			branch: "release",
			buildPath: "/apps/web",
			triggerType: "tag",
			watchPaths: ["apps/web/**"],
			enableSubmodules: false,
		});
	});

	it("sets a compose stack's branch and watch paths in one update", async () => {
		const one = vi.fn().mockResolvedValue({
			composeId: "c",
			sourceType: "gitea",
			giteaId: "gt",
			giteaOwner: "acme",
			giteaRepository: "stack",
			giteaBranch: "main",
		});
		const update = vi.fn().mockResolvedValue({});
		await run(
			"set_service_source",
			{ compose: { one, update } },
			{
				serviceType: "compose",
				serviceId: "c",
				branch: "dev",
				watchPaths: ["deploy/**"],
			},
		);
		expect(update).toHaveBeenCalledWith(
			expect.objectContaining({
				composeId: "c",
				sourceType: "gitea",
				giteaId: "gt",
				giteaOwner: "acme",
				giteaRepository: "stack",
				giteaBranch: "dev",
				watchPaths: ["deploy/**"],
			}),
		);
	});

	it("clears settings that don't belong to the new build type", async () => {
		const one = vi.fn().mockResolvedValue({
			applicationId: "a",
			buildType: "dockerfile",
			dockerfile: "Dockerfile",
			dockerContextPath: ".",
			dockerBuildStage: "prod",
		});
		const saveBuildType = vi.fn().mockResolvedValue(true);
		await run(
			"set_build_settings",
			{ application: { one, saveBuildType } },
			{ applicationId: "a", buildType: "railpack" },
		);
		expect(saveBuildType).toHaveBeenCalledWith(
			expect.objectContaining({
				buildType: "railpack",
				dockerfile: null,
				dockerContextPath: null,
				dockerBuildStage: null,
				railpackVersion: expect.any(String),
			}),
		);
	});

	it("converts resource units and health check durations for Swarm", async () => {
		const update = vi.fn().mockResolvedValue(true);
		const one = vi.fn().mockResolvedValue({
			postgresId: "p",
			memoryLimit: "536870912",
			cpuLimit: "500000000",
		});
		const result = await run(
			"set_resources",
			{ postgres: { one, update } },
			{
				serviceType: "postgres",
				serviceId: "p",
				memoryLimitMb: 512,
				cpuLimit: 0.5,
				cpuReservation: 0,
				healthCheck: { command: "pg_isready", intervalSeconds: 10, retries: 3 },
			},
		);
		expect(update).toHaveBeenCalledWith({
			postgresId: "p",
			memoryLimit: "536870912",
			cpuLimit: "500000000",
			cpuReservation: null,
			healthCheckSwarm: {
				Test: ["CMD-SHELL", "pg_isready"],
				Interval: 10_000_000_000,
				Retries: 3,
			},
		});
		expect(result).toMatchObject({ memoryLimitMb: 512, cpuLimit: 0.5 });
	});

	it("restarts without a rebuild", async () => {
		const reload = vi.fn().mockResolvedValue(true);
		await run(
			"restart_service",
			{ application: { one: async () => ({ appName: "web-x" }), reload } },
			{ serviceType: "application", serviceId: "a" },
		);
		expect(reload).toHaveBeenCalledWith({
			applicationId: "a",
			appName: "web-x",
		});

		const restartService = vi.fn().mockResolvedValue(true);
		await run(
			"restart_service",
			{ compose: { restartService } },
			{ serviceType: "compose", serviceId: "c", composeServiceName: "worker" },
		);
		expect(restartService).toHaveBeenCalledWith({
			composeId: "c",
			serviceName: "worker",
		});
	});

	it("creates a PostGIS database and never returns its password", async () => {
		const create = vi.fn().mockResolvedValue({
			postgresId: "p",
			databasePassword: "hunter2-hunter2",
		});
		const deploy = vi.fn().mockResolvedValue(true);
		const one = vi.fn().mockResolvedValue({
			postgresId: "p",
			name: "geo",
			appName: "geo-db",
			dockerImage: "postgis/postgis:16-3.4",
			databaseUser: "postgres",
			databaseName: "geo",
			databasePassword: "hunter2-hunter2",
			server: null,
		});
		const result = await run(
			"create_database",
			{
				postgres: { create, deploy, one },
				platformDefaults: { get: async () => ({ databaseImages: {} }) },
			},
			{
				engine: "postgres",
				environmentId: "env",
				name: "geo",
				dockerImage: "postgis/postgis:16-3.4",
				databaseName: "geo",
				databasePassword: "hunter2-hunter2",
			},
		);
		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({
				dockerImage: "postgis/postgis:16-3.4",
				databaseName: "geo",
				databaseUser: "postgres",
				databasePassword: "hunter2-hunter2",
			}),
		);
		expect(deploy).toHaveBeenCalledWith({ postgresId: "p" });
		expect(JSON.stringify(result)).not.toContain("hunter2");
		expect(result).toMatchObject({
			internal: { host: "geo-db", port: 5432, user: "postgres" },
			urlTemplate: "postgresql://postgres:${{secret.NAME}}@geo-db:5432/geo",
		});
	});

	it("keeps the rest of a domain when one field changes", async () => {
		const current = {
			domainId: "d",
			host: "app.example.com",
			path: "/",
			port: 3000,
			https: true,
			certificateType: "letsencrypt",
			customCertResolver: null,
			customEntrypoint: null,
			serviceName: null,
			domainType: "application",
			internalPath: "/",
			stripPath: false,
			middlewares: [],
			forwardAuthEnabled: false,
			enabled: true,
			applicationId: "a",
		};
		const one = vi.fn().mockResolvedValue(current);
		const update = vi.fn().mockResolvedValue({});
		await run(
			"update_domain",
			{ domain: { one, update } },
			{ domainId: "d", port: 8080, https: false },
		);
		expect(update).toHaveBeenCalledWith(
			expect.objectContaining({
				domainId: "d",
				host: "app.example.com",
				port: 8080,
				https: false,
				certificateType: "none",
				customCertResolver: "",
				forwardAuthEnabled: false,
			}),
		);
	});

	it("reports the server a service runs on", async () => {
		const result = await run(
			"get_service_server",
			{
				server: {
					forService: async (input: { applicationId?: string }) => {
						expect(input).toEqual({ applicationId: "a" });
						return {
							serverId: "s1",
							name: "edge-1",
							ipAddress: "10.0.0.5",
							status: "active",
							serverType: "deploy",
							local: false,
						};
					},
				},
				dnsSetup: { serviceTarget: async () => ({ ipv4: "203.0.113.7" }) },
			},
			{ serviceType: "application", serviceId: "a" },
		);
		expect(result).toMatchObject({
			server: {
				serverId: "s1",
				name: "edge-1",
				ipAddress: "10.0.0.5",
				status: "active",
			},
			publicIpv4: "203.0.113.7",
		});
	});

	it("reports the Dokploy host as no remote server", async () => {
		const result = await run(
			"get_service_server",
			{
				server: {
					forService: async () => ({
						serverId: null,
						name: "Dokploy server",
						ipAddress: "198.51.100.2",
						status: "active",
						serverType: null,
						local: true,
					}),
				},
			},
			{ serviceType: "postgres", serviceId: "p" },
		);
		expect(result).toMatchObject({
			server: null,
			runsOn: "the Dokploy host",
			hostIpAddress: "198.51.100.2",
		});
	});

	it("leaves file mount contents out", async () => {
		const result = await run(
			"list_mounts",
			{
				mounts: {
					listByServiceId: async () => [
						{
							mountId: "m",
							type: "file",
							mountPath: "/app/.env",
							content: "TOKEN=abc",
						},
					],
				},
			},
			{ serviceType: "application", serviceId: "a" },
		);
		expect(JSON.stringify(result)).not.toContain("TOKEN=abc");
		expect(result).toEqual([expect.objectContaining({ hasContent: true })]);
	});

	it("won't write a masked compose file back", async () => {
		const update = vi.fn();
		await expect(
			run(
				"set_compose_settings",
				{ compose: { update } },
				{ composeId: "c", composeFile: `password: ${MASK}` },
			),
		).rejects.toThrow(/mask/);
		expect(update).not.toHaveBeenCalled();
	});

	it("hands back the new application's id when a follow-up step is refused", async () => {
		const result = await run(
			"create_application",
			{
				application: {
					create: async () => ({ applicationId: "new-app" }),
					one: async () => ({ applicationId: "new-app", sourceType: "github" }),
					saveGithubProvider: async () => {
						throw new TRPCError({
							code: "UNAUTHORIZED",
							message: "You are not allowed to access this git provider",
						});
					},
				},
			},
			{
				environmentId: "env",
				name: "web",
				provider: "github",
				providerId: "gh",
				owner: "acme",
				repository: "web",
				branch: "main",
			},
		);
		expect(result).toMatchObject({ applicationId: "new-app" });
		expect((result as { sourceError: string }).sourceError).toMatch(
			/^Refused: .*admin can grant it/,
		);
	});
});

describe("refusals an agent can act on", () => {
	const refusal = async (name: string, error: unknown) => {
		const tool = TOOLS_BY_NAME.get(name);
		const failing = new Proxy(
			{},
			{
				get: () =>
					new Proxy(
						{},
						{
							get: () => async () => {
								throw error;
							},
						},
					),
			},
		);
		const caught = await tool
			?.run(failing as never, {
				applicationId: "a",
				serviceType: "application",
				serviceId: "a",
				buildArgs: "X=1",
				name: "web",
			})
			.catch((e: unknown) => e);
		return toolErrorMessage(caught, tool?.needs);
	};

	it("names the missing right from the scoped check", async () => {
		const message = await refusal(
			"set_build_variables",
			new TRPCError({
				code: "UNAUTHORIZED",
				message: "You don't have access to this resource (envVars:write)",
			}),
		);
		expect(message).toContain('"envVars:write" (write service variables)');
		expect(message).toContain("owner or admin can grant it");
		expect(message).not.toBe("UNAUTHORIZED");
	});

	it("names the organization right a member lacks", async () => {
		const message = await refusal(
			"create_project",
			new TRPCError({
				code: "BAD_REQUEST",
				message:
					"Error creating the project: Missing permission project:create",
			}),
		);
		expect(message).toContain('"project:create"');
	});

	it("falls back to the right the tool needs when the message doesn't say", async () => {
		const message = await refusal(
			"stop_service",
			new TRPCError({
				code: "UNAUTHORIZED",
				message: "You don't have access to this service",
			}),
		);
		expect(message).toContain('"deployment:create" (create deployments)');
	});

	it("blames the key's policy, not the role, when the key refuses", () => {
		const message = toolErrorMessage(
			new TRPCError({ code: "FORBIDDEN", message: "This key is read-only" }),
			"service:create",
		);
		expect(message).toMatch(/^Refused by the API key's own policy/);
		expect(message).not.toContain("service:create");
	});

	it("turns schema errors into a readable list", () => {
		const message = toolErrorMessage(
			new TRPCError({
				code: "BAD_REQUEST",
				message: JSON.stringify([
					{ path: ["branch"], message: "Invalid branch name" },
				]),
			}),
		);
		expect(message).toBe("Invalid input: branch: Invalid branch name");
	});

	it("leaves ordinary failures alone", () => {
		expect(toolErrorMessage(new Error("Application not found"))).toBe(
			"Application not found",
		);
	});
});
