import { IS_CLOUD } from "@dokploy/server/constants";
import {
	apiCreateAi,
	apiSaveAiCustomProviders,
	apiUpdateAi,
	deploySuggestionSchema,
} from "@dokploy/server/db/schema/ai";
import {
	assertServerAccess,
	createDomain,
	createMount,
	findEnvironmentById,
} from "@dokploy/server/index";
import {
	deleteAiSettings,
	getAiSettingById,
	getAiSettingsByOrganizationId,
	getCustomAiProviders,
	maskAiApiKey,
	resolveAiApiKey,
	resolveAiUpdateApiKey,
	saveAiSettings,
	saveCustomAiProviders,
	suggestVariants,
} from "@dokploy/server/services/ai";
import { createComposeByTemplate } from "@dokploy/server/services/compose";
import { providerFetch } from "@dokploy/server/services/logs-and-metrics/provider-fetch";
import {
	addNewService,
	checkServiceAccess,
	getDomainRestriction,
	hasPermission,
	isDomainAllowed,
	templateDomainInput,
} from "@dokploy/server/services/permission";
import { findProjectById } from "@dokploy/server/services/project";
import {
	getProviderHeaders,
	getProviderName,
	type Model,
	selectAIProvider,
} from "@dokploy/server/utils/ai/select-ai-provider";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { slugify } from "@/lib/slug";
import {
	adminProcedure,
	createTRPCRouter,
	withAnyPermission,
	withPermission,
} from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";
import {
	type AssistantReply,
	buildAssistantTools,
	callerFor,
	clip,
	isReadOnly,
	type ProposedAction,
	type ToolTrace,
} from "@/server/mcp/assistant";
import { TOOLS_BY_NAME } from "@/server/mcp/tools";
import { generatePassword } from "@/templates/utils";

const resolveInputApiKey = (
	input: { apiKey: string; apiUrl: string; aiId?: string },
	ctx: { user: { id: string }; session: { activeOrganizationId: string } },
) =>
	resolveAiApiKey({
		apiKey: input.apiKey,
		apiUrl: input.apiUrl,
		aiId: input.aiId,
		organizationId: ctx.session.activeOrganizationId,
		authorize: () => hasPermission(ctx, { ai: ["update"] }),
	});

export const aiRouter = createTRPCRouter({
	one: withAnyPermission("ai", ["read", "update"])
		.input(z.object({ aiId: z.string() }))
		.query(async ({ input, ctx }) => {
			const setting = await getAiSettingById(
				input.aiId,
				ctx.session.activeOrganizationId,
			);
			return maskAiApiKey(setting);
		}),

	getModels: withAnyPermission("ai", ["read", "create", "update"])
		.input(
			z.object({
				apiUrl: z.string().min(1),
				apiKey: z.string(),
				aiId: z.string().optional(),
			}),
		)
		.query(async ({ input, ctx }) => {
			try {
				const apiKey = await resolveInputApiKey(input, ctx);
				const providerName = getProviderName(input.apiUrl);
				const headers = getProviderHeaders(input.apiUrl, apiKey);
				let response = null;
				switch (providerName) {
					case "ollama":
						response = await providerFetch(`${input.apiUrl}/api/tags`, {
							headers,
						});
						break;
					case "gemini":
						response = await providerFetch(
							`${input.apiUrl}/models?key=${encodeURIComponent(apiKey)}`,
							{ headers: {} },
						);
						break;
					case "perplexity":
						// Perplexity doesn't have a /models endpoint, return hardcoded list
						return [
							{
								id: "sonar-deep-research",
								object: "model",
								created: Date.now(),
								owned_by: "perplexity",
							},
							{
								id: "sonar-reasoning-pro",
								object: "model",
								created: Date.now(),
								owned_by: "perplexity",
							},
							{
								id: "sonar-reasoning",
								object: "model",
								created: Date.now(),
								owned_by: "perplexity",
							},
							{
								id: "sonar-pro",
								object: "model",
								created: Date.now(),
								owned_by: "perplexity",
							},
							{
								id: "sonar",
								object: "model",
								created: Date.now(),
								owned_by: "perplexity",
							},
						] as Model[];
					case "zai":
						return [
							{
								id: "glm-5",
								object: "model",
								created: Date.now(),
								owned_by: "zai",
							},
							{
								id: "glm-4.7",
								object: "model",
								created: Date.now(),
								owned_by: "zai",
							},
						] as Model[];
					case "minimax":
						return [
							{
								id: "MiniMax-M2.7",
								object: "model",
								created: Date.now(),
								owned_by: "minimax",
							},
						] as Model[];
					default:
						if (!apiKey)
							throw new TRPCError({
								code: "BAD_REQUEST",
								message: "API key must contain at least 1 character(s)",
							});
						response = await providerFetch(`${input.apiUrl}/models`, {
							headers,
						});
				}

				if (!response.ok) {
					const errorText = await response.text();
					throw new Error(`Failed to fetch models: ${errorText}`);
				}

				const res = await response.json();

				if (Array.isArray(res)) {
					return res.map((model) => ({
						id: model.id || model.name,
						object: "model",
						created: Date.now(),
						owned_by: "provider",
					}));
				}

				if (res.models) {
					return res.models.map((model: any) => ({
						id: model.id || model.name,
						object: "model",
						created: Date.now(),
						owned_by: "provider",
					})) as Model[];
				}

				if (res.data) {
					return res.data as Model[];
				}

				const possibleModels =
					(Object.values(res).find(Array.isArray) as any[]) || [];
				return possibleModels.map((model) => ({
					id: model.id || model.name,
					object: "model",
					created: Date.now(),
					owned_by: "provider",
				})) as Model[];
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: error instanceof Error ? error?.message : `Error: ${error}`,
				});
			}
		}),
	create: withPermission("ai", "create")
		.input(apiCreateAi)
		.mutation(async ({ ctx, input }) => {
			const result = await saveAiSettings(
				ctx.session.activeOrganizationId,
				input,
			);
			await audit(ctx, {
				action: "create",
				resourceType: "ai",
				resourceName: input.name,
			});
			return result;
		}),

	update: withPermission("ai", "update")
		.input(apiUpdateAi)
		.mutation(async ({ ctx, input }) => {
			const existing = await getAiSettingById(
				input.aiId,
				ctx.session.activeOrganizationId,
			);
			input.apiKey = resolveAiUpdateApiKey(input, existing);
			const result = await saveAiSettings(
				ctx.session.activeOrganizationId,
				input,
				false,
			);
			await audit(ctx, {
				action: "update",
				resourceType: "ai",
				resourceId: input.aiId,
				resourceName: input.name,
			});
			return result;
		}),

	getAll: withAnyPermission("ai", ["read", "create", "update", "delete"]).query(
		async ({ ctx }) => {
			const settings = await getAiSettingsByOrganizationId(
				ctx.session.activeOrganizationId,
			);
			return settings.map(({ apiKey, ...rest }) => rest);
		},
	),

	delete: withPermission("ai", "delete")
		.input(z.object({ aiId: z.string() }))
		.mutation(async ({ input, ctx }) => {
			const setting = await getAiSettingById(
				input.aiId,
				ctx.session.activeOrganizationId,
			);
			await deleteAiSettings(input.aiId, ctx.session.activeOrganizationId);
			await audit(ctx, {
				action: "delete",
				resourceType: "ai",
				resourceId: input.aiId,
				resourceName: setting.name,
			});
			return true;
		}),

	getCustomProviders: withAnyPermission("ai", [
		"read",
		"create",
		"update",
	]).query(async ({ ctx }) => {
		return await getCustomAiProviders(ctx.session.activeOrganizationId);
	}),

	saveCustomProviders: adminProcedure
		.input(apiSaveAiCustomProviders)
		.mutation(async ({ ctx, input }) => {
			return await saveCustomAiProviders(
				ctx.session.activeOrganizationId,
				input.providers,
			);
		}),

	getEnabledProviders: withPermission("ai", "read").query(async ({ ctx }) => {
		const settings = await getAiSettingsByOrganizationId(
			ctx.session.activeOrganizationId,
		);
		return settings
			.filter((s) => s.isEnabled)
			.map((s) => ({ aiId: s.aiId, name: s.name, model: s.model }));
	}),

	analyzeLogs: withPermission("ai", "read")
		.input(
			z.object({
				aiId: z.string().min(1),
				logs: z.string().min(1),
				context: z.enum(["build", "runtime"]),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			try {
				const aiSettings = await getAiSettingById(
					input.aiId,
					ctx.session.activeOrganizationId,
				);
				if (!aiSettings?.isEnabled) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "AI provider is not enabled",
					});
				}

				const provider = await selectAIProvider(aiSettings);
				const { generateText } = await import("ai");
				const model = provider(aiSettings.model);

				const contextLabel =
					input.context === "build" ? "build/deployment" : "runtime/container";

				const result = await generateText({
					model,
					prompt: `You are a DevOps engineer analyzing ${contextLabel} logs. Analyze the following logs and provide:

1. **Summary**: A brief summary of what's happening
2. **Issues Found**: Any errors, warnings, or problems detected
3. **Root Cause**: The most likely root cause if there are errors
4. **Suggested Fix**: Actionable steps to resolve the issues

Be concise and practical. Focus on the most important issues. If the logs look healthy, say so briefly.

Logs:
${input.logs}`,
				});

				return { analysis: result.text };
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						error instanceof Error
							? error.message
							: `Analysis failed: ${error}`,
				});
			}
		}),

	chat: withPermission("ai", "read")
		.input(
			z.object({
				aiId: z.string().min(1),
				message: z.string().min(1).max(8000),
				pageContext: z.string().max(4000).optional(),
				permission: z.enum(["read", "write", "debug"]).default("read"),
				history: z
					.array(
						z.object({
							role: z.enum(["user", "assistant"]),
							content: z.string().max(8000),
						}),
					)
					.max(20)
					.optional(),
			}),
		)
		.mutation(async ({ input, ctx }): Promise<AssistantReply> => {
			try {
				const aiSettings = await getAiSettingById(
					input.aiId,
					ctx.session.activeOrganizationId,
				);
				if (!aiSettings?.isEnabled) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "AI provider is not enabled",
					});
				}

				const provider = await selectAIProvider(aiSettings);
				const { generateText, stepCountIs } = await import("ai");
				const model = provider(aiSettings.model);

				const modeGuidance =
					input.permission === "read"
						? "You are in READ mode: look things up with your tools and answer. You have no tools that change anything."
						: input.permission === "write"
							? "You are in WRITE mode: look things up with your tools, and when the user asks for a change, call the matching tool. Those calls are not executed; they appear to the user as proposals to confirm, so say what each will do."
							: "You are in DEBUG mode: find the cause from deployments, containers and server state before suggesting anything. Fixes you call as tools are proposals the user confirms.";

				const caller = await callerFor(ctx);
				const proposals: ProposedAction[] = [];
				const trace: ToolTrace[] = [];
				const started = Date.now();

				const result = await generateText({
					model,
					system: `You are Dokploy's in-app assistant, operating a self-hosted PaaS (projects, services, deployments, servers, backups, schedules) on behalf of the signed-in user, with exactly their permissions.

${modeGuidance}

Use tools instead of guessing: never invent project, service or server names or ids. Start with list_projects when you need to find something. Keep answers short and practical. Format answers as Markdown (short paragraphs, lists, inline code for names and commands); never write HTML tags.

Current page: ${input.pageContext || "(unknown)"}`,
					messages: [
						...(input.history ?? []).map((m) => ({
							role: m.role,
							content: m.content,
						})),
						{ role: "user" as const, content: input.message },
					],
					tools: buildAssistantTools(
						caller,
						input.permission,
						proposals,
						trace,
					),
					stopWhen: stepCountIs(8),
				});

				return {
					reply: result.text,
					actions: proposals,
					tools: trace,
					durationMs: Date.now() - started,
				};
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						error instanceof Error ? error.message : `Chat failed: ${error}`,
				});
			}
		}),

	/** Runs an action the assistant proposed, once the user has confirmed it. */
	runAction: withPermission("ai", "read")
		.input(
			z.object({
				tool: z.string().min(1),
				args: z.record(z.string(), z.unknown()).default({}),
			}),
		)
		.mutation(async ({ input, ctx }): Promise<{ result: string }> => {
			const entry = TOOLS_BY_NAME.get(input.tool);
			if (!entry || isReadOnly(entry)) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: `Not an action the assistant can run: ${input.tool}`,
				});
			}
			try {
				const result = await entry.run(await callerFor(ctx), input.args);
				await audit(ctx, {
					action: "run",
					resourceType: "agent",
					resourceName: `assistant: ${input.tool}`,
					metadata: { args: input.args },
				});
				return { result: clip(result) };
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: error instanceof Error ? error.message : String(error),
				});
			}
		}),

	testConnection: withAnyPermission("ai", ["create", "update"])
		.input(
			z.object({
				apiUrl: z.string().min(1),
				apiKey: z.string(),
				model: z.string().min(1),
				aiId: z.string().optional(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			try {
				const apiKey = await resolveInputApiKey(input, ctx);
				const { generateText } = await import("ai");
				const provider = await selectAIProvider({
					apiUrl: input.apiUrl,
					apiKey,
				});
				const model = provider(input.model);
				const result = await generateText({
					model,
					prompt: "Reply with 'ok'",
				});
				if (!result.text) {
					throw new Error("No response received from the model");
				}
				return { success: true, message: "Connection successful" };
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message:
						error instanceof Error
							? error.message
							: `Connection failed: ${error}`,
				});
			}
		}),

	suggest: withPermission("ai", "read")
		.input(
			z.object({
				aiId: z.string(),
				input: z.string(),
				serverId: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			try {
				return await suggestVariants({
					...input,
					organizationId: ctx.session.activeOrganizationId,
				});
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: error instanceof Error ? error?.message : `Error: ${error}`,
				});
			}
		}),
	deploy: withPermission("ai", "read")
		.input(deploySuggestionSchema)
		.mutation(async ({ ctx, input }) => {
			await assertServerAccess(ctx.session, input.serverId ?? null);
			const environment = await findEnvironmentById(input.environmentId);
			const project = await findProjectById(environment.projectId);
			await checkServiceAccess(ctx, environment.projectId, "create");

			if (IS_CLOUD && !input.serverId) {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message: "You need to use a server to create a compose",
				});
			}

			const projectName = slugify(`${project.name} ${input.id}`);

			const compose = await createComposeByTemplate({
				...input,
				composeFile: input.dockerCompose,
				env: input.envVariables,
				serverId: input.serverId,
				name: input.name,
				sourceType: "raw",
				appName: `${projectName}-${generatePassword(6)}`,
				environmentId: input.environmentId,
			});

			const skippedDomains: string[] = [];
			if (input.domains && input.domains?.length > 0) {
				const restriction = await getDomainRestriction(ctx);
				for (const domain of input.domains) {
					const domainInput = templateDomainInput(domain, restriction);
					if (!isDomainAllowed(restriction, domainInput)) {
						skippedDomains.push(domainInput.host);
						continue;
					}
					await createDomain({
						...domainInput,
						domainType: "compose",
						composeId: compose.composeId,
					});
				}
			}
			if (input.configFiles && input.configFiles?.length > 0) {
				for (const mount of input.configFiles) {
					await createMount({
						filePath: mount.filePath,
						mountPath: "",
						content: mount.content,
						serviceId: compose.composeId,
						serviceType: "compose",
						type: "file",
					});
				}
			}

			await addNewService(ctx, compose.composeId);

			return { skippedDomains };
		}),
});
