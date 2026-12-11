import {
	ASSISTANT_ACTION,
	ASSISTANT_MESSAGE,
	ASSISTANT_MODES,
	type AssistantDenial,
	type AssistantPolicy,
	accessDenial,
	actionCapDenial,
	getAssistantMode,
	getAssistantPolicy,
	getAssistantUsage,
	MAX_ASSISTANT_STEPS,
	messageCapDenial,
	modeDenial,
	saveAssistantPolicy,
	setAssistantMode,
} from "@dokploy/server/services/abhash/agents/assistant";
import { redactForAssistant } from "@dokploy/server/services/abhash/agents/redact";
import { getAiSettingById } from "@dokploy/server/services/ai";
import { hasPermission } from "@dokploy/server/services/permission";
import { selectAIProvider } from "@dokploy/server/utils/ai/select-ai-provider";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
	adminProcedure,
	createTRPCRouter,
	protectedProcedure,
	withPermission,
} from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";
import {
	type AssistantAction,
	type AssistantReply,
	assistantToolList,
	buildAssistantTools,
	callerFor,
	errorText,
	forModel,
	isDestructive,
	isReadOnly,
	MODE_GUIDANCE,
	type ToolTrace,
} from "@/server/mcp/assistant";
import { TOOLS, TOOLS_BY_NAME } from "@/server/mcp/tools";

type Ctx = Parameters<typeof audit>[0] & {
	user: { id: string; role: string };
	session: { activeOrganizationId: string };
};

const deny = (denial: AssistantDenial | null) => {
	if (denial) throw new TRPCError(denial);
};

/** Policy, mode and today's use for the signed-in person, or why they're out. */
const load = async (ctx: Ctx) => {
	const organizationId = ctx.session.activeOrganizationId;
	const policy = await getAssistantPolicy(organizationId);
	const denial =
		accessDenial(policy, { userId: ctx.user.id, role: ctx.user.role }) ??
		((await hasPermission(ctx as never, { ai: ["read"] }))
			? null
			: {
					code: "FORBIDDEN" as const,
					message: "Your role doesn't include the assistant.",
				});
	const mode = await getAssistantMode(organizationId, ctx.user.id, policy);
	return { organizationId, policy, denial, mode };
};

const recordAction = (
	ctx: Ctx,
	action: AssistantAction,
	extra: Record<string, unknown>,
) =>
	audit(ctx, {
		action: "run",
		resourceType: "ai",
		resourceName: `assistant: ${action.tool}`,
		metadata: {
			kind: ASSISTANT_ACTION,
			tool: action.tool,
			args: redactForAssistant(action.args),
			status: action.status,
			ran: action.status === "done",
			destructive: action.destructive,
			note: action.note,
			...extra,
		},
	});

const policyInput = z.object({
	enabled: z.boolean(),
	everyone: z.boolean(),
	roles: z.array(z.string().min(1).max(100)).max(50),
	userIds: z.array(z.string().min(1).max(100)).max(500),
	modes: z.array(z.enum(ASSISTANT_MODES)).min(1),
	disabledTools: z.array(z.string().min(1).max(100)).max(200),
	approveAllWrites: z.boolean(),
	approveTools: z.array(z.string().min(1).max(100)).max(200),
	caps: z.object({
		messages: z.number().int().min(0).max(100_000).nullable(),
		actions: z.number().int().min(0).max(100_000).nullable(),
		tokens: z.number().int().min(0).max(1_000_000_000).nullable(),
	}),
	maxSteps: z.number().int().min(1).max(MAX_ASSISTANT_STEPS),
});

export const abhashAssistantRouter = createTRPCRouter({
	/** What the panel needs: whether it may be used, the mode, today's use. */
	state: protectedProcedure.query(async ({ ctx }) => {
		const { organizationId, policy, denial, mode } = await load(ctx);
		return {
			blocked: denial?.message ?? null,
			mode,
			modes: policy.modes,
			caps: policy.caps,
			usage: denial
				? null
				: await getAssistantUsage(organizationId, ctx.user.id),
		};
	}),

	setMode: protectedProcedure
		.input(z.object({ mode: z.enum(ASSISTANT_MODES) }))
		.mutation(async ({ ctx, input }) => {
			const { organizationId, policy, denial } = await load(ctx);
			deny(denial);
			deny(modeDenial(policy, input.mode));
			await setAssistantMode(organizationId, ctx.user.id, input.mode);
			await audit(ctx, {
				action: "update",
				resourceType: "ai",
				resourceName: "assistant mode",
				metadata: { mode: input.mode },
			});
			return input.mode;
		}),

	chat: withPermission("ai", "read")
		.input(
			z.object({
				aiId: z.string().min(1),
				message: z.string().min(1).max(8000),
				pageContext: z.string().max(4000).optional(),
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
			const { organizationId, policy, denial, mode } = await load(ctx);
			deny(denial);
			deny(modeDenial(policy, mode));
			const usage = await getAssistantUsage(organizationId, ctx.user.id);
			deny(messageCapDenial(policy.caps, usage));

			const aiSettings = await getAiSettingById(input.aiId, organizationId);
			if (!aiSettings?.isEnabled) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "AI provider is not enabled",
				});
			}

			const caller = await callerFor(ctx);
			const actions: AssistantAction[] = [];
			const trace: ToolTrace[] = [];
			const started = Date.now();
			let actionsUsed = usage.actions;

			try {
				const provider = await selectAIProvider(aiSettings);
				const { generateText, stepCountIs } = await import("ai");
				const result = await generateText({
					model: provider(aiSettings.model),
					system: `You are Dokploy's in-app assistant, operating a self-hosted PaaS (projects, services, deployments, servers, backups, schedules) on behalf of the signed-in user, with exactly their permissions.

${MODE_GUIDANCE[mode]}

Secret values (variables, passwords, keys, tokens) are masked as •••• before you see them. Never ask for them and never write •••• back as a value; keep a masked variable's line as it is and it keeps its stored value.

Use tools instead of guessing: never invent project, service or server names or ids. Start with list_projects when you need to find something. Keep answers short and practical. Format answers as Markdown (short paragraphs, lists, inline code for names and commands); never write HTML tags.

Current page: ${input.pageContext || "(unknown)"}`,
					messages: [
						...(input.history ?? []).map((m) => ({
							role: m.role,
							content: m.content,
						})),
						{ role: "user" as const, content: input.message },
					],
					tools: buildAssistantTools(caller, {
						mode,
						policy,
						actions,
						trace,
						gate: () => actionCapDenial(policy.caps, actionsUsed),
						onAction: async (action) => {
							if (action.status === "done") actionsUsed += 1;
							await recordAction(ctx, action, { mode, approved: false });
						},
					}),
					stopWhen: stepCountIs(Math.min(policy.maxSteps, MAX_ASSISTANT_STEPS)),
				});

				await audit(ctx, {
					action: "create",
					resourceType: "ai",
					resourceName: "assistant message",
					metadata: {
						kind: ASSISTANT_MESSAGE,
						mode,
						provider: aiSettings.name,
						steps: result.steps.length,
						tokens: result.totalUsage?.totalTokens ?? 0,
						tools: trace.map((entry) => entry.tool),
						proposed: actions.filter(
							(action) =>
								action.status === "proposed" ||
								action.status === "needs_approval",
						).length,
					},
				});

				return {
					reply: result.text,
					actions,
					tools: trace,
					durationMs: Date.now() - started,
					mode,
				};
			} catch (error) {
				if (error instanceof TRPCError) throw error;
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: errorText(error),
				});
			}
		}),

	/** Runs a step the assistant proposed, once the person has approved it. */
	runAction: withPermission("ai", "read")
		.input(
			z.object({
				tool: z.string().min(1),
				args: z.record(z.string(), z.unknown()).default({}),
			}),
		)
		.mutation(async ({ input, ctx }): Promise<{ result: string }> => {
			const { organizationId, policy, denial, mode } = await load(ctx);
			deny(denial);
			if (mode === "ask") {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "Switch to Propose or Act to run changes.",
				});
			}
			const entry = TOOLS_BY_NAME.get(input.tool);
			if (
				!entry ||
				isReadOnly(entry) ||
				!assistantToolList(mode, policy).includes(entry)
			) {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: `The assistant isn't allowed to run ${input.tool}.`,
				});
			}
			const usage = await getAssistantUsage(organizationId, ctx.user.id);
			const action: AssistantAction = {
				tool: entry.name,
				args: input.args,
				summary: entry.name,
				destructive: isDestructive(entry),
				status: "done",
			};
			const capped = actionCapDenial(policy.caps, usage.actions);
			if (capped) {
				await recordAction(
					ctx,
					{ ...action, status: "blocked", note: capped.message },
					{ mode, approved: true },
				);
				deny(capped);
			}
			try {
				const result = await entry.run(await callerFor(ctx), input.args);
				await recordAction(ctx, action, { mode, approved: true });
				return { result: forModel(result) };
			} catch (error) {
				const message = errorText(error);
				await recordAction(
					ctx,
					{ ...action, status: "failed", note: message },
					{ mode, approved: true },
				);
				throw new TRPCError({ code: "BAD_REQUEST", message });
			}
		}),

	policy: createTRPCRouter({
		get: adminProcedure.query(async ({ ctx }) => ({
			policy: await getAssistantPolicy(ctx.session.activeOrganizationId),
			tools: TOOLS.filter((entry) => !entry.revealsSecrets).map((entry) => ({
				name: entry.name,
				readOnly: isReadOnly(entry),
				destructive: isDestructive(entry),
			})),
			maxSteps: MAX_ASSISTANT_STEPS,
		})),

		save: adminProcedure
			.input(policyInput)
			.mutation(async ({ ctx, input }): Promise<AssistantPolicy> => {
				const saved = await saveAssistantPolicy(
					ctx.session.activeOrganizationId,
					input,
					ctx.user.id,
				);
				await audit(ctx, {
					action: "update",
					resourceType: "settings",
					resourceName: "assistant policy",
					metadata: { ...saved },
				});
				return saved;
			}),
	}),
});
