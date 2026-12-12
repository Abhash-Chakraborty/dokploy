import { db } from "@dokploy/server/db";
import { auditLog } from "@dokploy/server/db/schema";
import {
	ASSISTANT_ACTION,
	ASSISTANT_LEVELS,
	ASSISTANT_MESSAGE,
	ASSISTANT_MODES,
	ASSISTANT_TOOL_GROUPS,
	type AssistantDenial,
	type AssistantPolicy,
	accessDenial,
	accessLevel,
	actionCapDenial,
	getAssistantMode,
	getAssistantPolicy,
	getAssistantUsage,
	MAX_ASSISTANT_STEPS,
	messageCapDenial,
	modeDenial,
	modesFor,
	saveAssistantPolicy,
	setAssistantMode,
	toolAllowed,
	toolGroup,
} from "@dokploy/server/services/abhash/agents/assistant";
import { redactForAssistant } from "@dokploy/server/services/abhash/agents/redact";
import {
	appendMessage,
	claimAction,
	createThread,
	deleteThread,
	getThread,
	listThreads,
	renameThread,
	settleAction,
	splitForEdit,
	splitForRegenerate,
	titleFrom,
	truncateFrom,
} from "@dokploy/server/services/abhash/agents/threads";
import { getAiSettingById } from "@dokploy/server/services/ai";
import { hasPermission } from "@dokploy/server/services/permission";
import { selectAIProvider } from "@dokploy/server/utils/ai/select-ai-provider";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, like, or } from "drizzle-orm";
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
import { runTurn } from "@/server/mcp/assistant-turn";
import { settleUi, type UiCall } from "@/server/mcp/assistant-ui";
import { TOOLS, TOOLS_BY_NAME } from "@/server/mcp/tools";

export const ASSISTANT_UI = "assistant.ui";

type Ctx = Parameters<typeof audit>[0] & {
	user: { id: string; role: string };
	session: { activeOrganizationId: string };
};

const deny = (denial: AssistantDenial | null) => {
	if (denial) throw new TRPCError(denial);
};

const badRequest = <T>(work: () => T): T => {
	try {
		return work();
	} catch (error) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: error instanceof Error ? error.message : String(error),
		});
	}
};

const claim = (
	ctx: Ctx,
	input: { messageId: string; actionId: string },
	next: "done" | "denied",
) =>
	claimAction(owner(ctx), input.messageId, input.actionId, next).catch(
		(error: unknown) => {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: error instanceof Error ? error.message : String(error),
			});
		},
	);

/** Policy, mode and today's use for the signed-in person, or why they're out. */
const load = async (ctx: Ctx) => {
	const organizationId = ctx.session.activeOrganizationId;
	const stored = await getAssistantPolicy(organizationId);
	const person = { userId: ctx.user.id, role: ctx.user.role };
	const level = accessLevel(stored, person);
	const policy = { ...stored, modes: modesFor(stored, level) };
	const denial =
		accessDenial(stored, person) ??
		((await hasPermission(ctx as never, { ai: ["read"] }))
			? null
			: {
					code: "FORBIDDEN" as const,
					message: "Your role doesn't include the assistant.",
				});
	const mode = await getAssistantMode(organizationId, ctx.user.id, policy);
	return { organizationId, policy, denial, mode, level };
};

const owner = (ctx: Ctx) => ({
	organizationId: ctx.session.activeOrganizationId,
	userId: ctx.user.id,
});

const recordUi = (ctx: Ctx, call: UiCall, result: unknown) => {
	const ok =
		!!result &&
		typeof result === "object" &&
		(result as { ok?: unknown }).ok !== false;
	return audit(ctx, {
		action: "run",
		resourceType: "ai",
		resourceName: `assistant: ${call.tool}`,
		metadata: {
			kind: ASSISTANT_UI,
			tool: call.tool,
			args: redactForAssistant(call.input),
			status: ok ? "done" : "failed",
			ran: false,
			note: ok
				? undefined
				: String((result as { error?: unknown })?.error ?? "Failed"),
		},
	});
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
	levels: z.object({
		roles: z.record(z.string().max(100), z.enum(ASSISTANT_LEVELS)),
		users: z.record(z.string().max(100), z.enum(ASSISTANT_LEVELS)),
	}),
	groups: z.array(z.enum(ASSISTANT_TOOL_GROUPS)),
});

const attachmentInput = z.object({
	kind: z.enum(["text", "image"]),
	name: z.string().min(1).max(200),
	data: z
		.string()
		.max(2_000_000)
		.refine(
			(value) =>
				!value.startsWith("data:") ||
				/^data:image\/(png|jpeg|gif|webp);base64,/.test(value),
			"Only PNG, JPEG, GIF or WebP images",
		),
});

export const abhashAssistantRouter = createTRPCRouter({
	/** What the panel needs: whether it may be used, the mode, today's use. */
	state: protectedProcedure.query(async ({ ctx }) => {
		const { organizationId, policy, denial, mode, level } = await load(ctx);
		return {
			blocked: denial?.message ?? null,
			mode,
			level,
			ui: toolAllowed(policy, "ui_look"),
			approveAllWrites: policy.approveAllWrites,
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

	threads: createTRPCRouter({
		list: protectedProcedure
			.input(z.object({ search: z.string().max(200).optional() }).optional())
			.query(({ ctx, input }) => listThreads(owner(ctx), input?.search)),

		get: protectedProcedure
			.input(z.object({ id: z.string().min(1) }))
			.query(async ({ ctx, input }) => {
				const thread = await getThread(owner(ctx), input.id);
				if (!thread) {
					throw new TRPCError({ code: "NOT_FOUND", message: "Chat not found" });
				}
				return thread;
			}),

		rename: protectedProcedure
			.input(
				z.object({ id: z.string().min(1), title: z.string().min(1).max(120) }),
			)
			.mutation(async ({ ctx, input }) => {
				const row = await renameThread(owner(ctx), input.id, input.title);
				if (!row) {
					throw new TRPCError({ code: "NOT_FOUND", message: "Chat not found" });
				}
				return row;
			}),

		remove: protectedProcedure
			.input(z.object({ id: z.string().min(1) }))
			.mutation(async ({ ctx, input }) => {
				if (!(await deleteThread(owner(ctx), input.id))) {
					throw new TRPCError({ code: "NOT_FOUND", message: "Chat not found" });
				}
				return true;
			}),
	}),

	/**
	 * One turn of a chat, streamed. Sending a new message, editing an earlier
	 * one (which drops it and everything after) and answering the last
	 * question again all come through here. Unsubscribing stops the model.
	 */
	send: withPermission("ai", "read")
		.meta({
			openapi: {
				path: "/assistant/send",
				method: "POST",
				override: true,
				enabled: false,
			},
		})
		.input(
			z.object({
				threadId: z.string().min(1).optional(),
				aiId: z.string().min(1),
				text: z.string().max(8000).default(""),
				attachments: z.array(attachmentInput).max(4).default([]),
				pageContext: z.string().max(4000).optional(),
				editMessageId: z.string().min(1).optional(),
				regenerate: z.boolean().optional(),
			}),
		)
		.subscription(async function* ({ ctx, input, signal }) {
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

			const mine = owner(ctx);
			let thread = input.threadId
				? await getThread(mine, input.threadId)
				: null;
			if (input.threadId && !thread) {
				throw new TRPCError({ code: "NOT_FOUND", message: "Chat not found" });
			}
			let history = thread?.messages ?? [];
			let userMessage: (typeof history)[number];

			if (input.regenerate) {
				const { question, drop } = badRequest(() =>
					splitForRegenerate(history),
				);
				if (drop[0] && thread) await truncateFrom(thread.id, drop[0].position);
				history = history.filter(
					(message) => message.position < question.position,
				);
				userMessage = question;
			} else {
				if (!input.text.trim() && input.attachments.length === 0) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "Write a message first",
					});
				}
				if (input.editMessageId && thread) {
					const { keep, drop } = badRequest(() =>
						splitForEdit(history, input.editMessageId as string),
					);
					if (drop[0]) await truncateFrom(thread.id, drop[0].position);
					history = keep;
				}
				if (!thread) {
					const created = await createThread(mine, input.text);
					thread = { ...created, messages: [] };
				} else if (history.length === 0 && thread.title === "New chat") {
					await renameThread(mine, thread.id, titleFrom(input.text));
				}
				userMessage = await appendMessage(thread.id, "user", input.text, {
					attachments: input.attachments,
				});
			}
			if (!thread)
				throw new TRPCError({ code: "NOT_FOUND", message: "Chat not found" });

			yield { type: "start" as const, threadId: thread.id, userMessage };
			const controller = new AbortController();
			signal?.addEventListener("abort", () => controller.abort(), {
				once: true,
			});
			yield* runTurn({
				ctx,
				threadId: thread.id,
				history,
				userMessage,
				mode,
				policy,
				actionsUsed: usage.actions,
				aiSettings: aiSettings as never,
				pageContext: input.pageContext,
				signal: controller.signal,
				record: {
					action: (action) =>
						recordAction(ctx, action, { mode, approved: false }),
					ui: (call, result) => recordUi(ctx, call, result),
					message: (metadata) =>
						audit(ctx, {
							action: "create",
							resourceType: "ai",
							resourceName: "assistant message",
							metadata,
						}),
				},
			});
		}),

	/** The page's answer to a UI tool call the model made. */
	uiResult: protectedProcedure
		.input(z.object({ callId: z.string().min(1), result: z.unknown() }))
		.mutation(({ ctx, input }) => ({
			settled: settleUi(ctx.user.id, input.callId, input.result ?? null),
		})),

	/**
	 * Approves or denies a step waiting in a chat. What runs is the step as it
	 * was recorded in the chat, claimed once, never arguments the browser sends.
	 */
	decide: withPermission("ai", "read")
		.input(
			z.object({
				messageId: z.string().min(1),
				actionId: z.string().min(1),
				approve: z.boolean(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { organizationId, policy, denial, mode } = await load(ctx);
			deny(denial);
			if (!input.approve) {
				const { action } = await claim(ctx, input, "denied");
				await recordAction(
					ctx,
					{ ...action, status: "blocked", note: "Denied by the person" },
					{ mode, approved: false, denied: true },
				);
				return { status: "denied" as const, result: null };
			}
			if (mode === "ask") {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "Switch to Propose or Act to run changes.",
				});
			}
			const usage = await getAssistantUsage(organizationId, ctx.user.id);
			deny(actionCapDenial(policy.caps, usage.actions));
			const { action: stored } = await claim(ctx, input, "done");
			const entry = TOOLS_BY_NAME.get(stored.tool);
			const action: AssistantAction = { ...stored, status: "done" };
			if (
				!entry ||
				isReadOnly(entry) ||
				!assistantToolList(mode, policy).includes(entry)
			) {
				const note = `The assistant isn't allowed to run ${stored.tool}.`;
				await settleAction(input.messageId, input.actionId, {
					status: "blocked",
					note,
				});
				throw new TRPCError({ code: "FORBIDDEN", message: note });
			}
			try {
				const result = await entry.run(await callerFor(ctx), stored.args);
				await recordAction(ctx, action, { mode, approved: true });
				return { status: "done" as const, result: forModel(result) };
			} catch (error) {
				const note = errorText(error);
				await settleAction(input.messageId, input.actionId, {
					status: "failed",
					note,
				});
				await recordAction(
					ctx,
					{ ...action, status: "failed", note },
					{ mode, approved: true },
				);
				throw new TRPCError({ code: "BAD_REQUEST", message: note });
			}
		}),

	/** Every tool call and UI action the assistant made, newest first. */
	activity: adminProcedure
		.input(
			z
				.object({
					userId: z.string().optional(),
					limit: z.number().int().min(1).max(200).default(50),
				})
				.optional(),
		)
		.query(async ({ ctx, input }) => {
			const rows = await db
				.select()
				.from(auditLog)
				.where(
					and(
						eq(auditLog.organizationId, ctx.session.activeOrganizationId),
						eq(auditLog.resourceType, "ai"),
						or(
							like(auditLog.metadata, `%"kind":"${ASSISTANT_ACTION}"%`),
							like(auditLog.metadata, `%"kind":"${ASSISTANT_UI}"%`),
						),
						input?.userId ? eq(auditLog.userId, input.userId) : undefined,
					),
				)
				.orderBy(desc(auditLog.createdAt))
				.limit(input?.limit ?? 50);
			return rows.map((row) => {
				let meta: Record<string, unknown> = {};
				try {
					meta = JSON.parse(row.metadata ?? "{}");
				} catch {}
				return {
					id: row.id,
					userEmail: row.userEmail,
					userId: row.userId,
					createdAt: row.createdAt,
					tool: String(meta.tool ?? row.resourceName ?? ""),
					ui: meta.kind === ASSISTANT_UI,
					status: String(meta.status ?? ""),
					approved: meta.approved === true,
					args: (meta.args ?? {}) as Record<string, unknown>,
					note: typeof meta.note === "string" ? meta.note : null,
				};
			});
		}),

	policy: createTRPCRouter({
		get: adminProcedure.query(async ({ ctx }) => ({
			policy: await getAssistantPolicy(ctx.session.activeOrganizationId),
			tools: TOOLS.filter((entry) => !entry.revealsSecrets).map((entry) => ({
				name: entry.name,
				readOnly: isReadOnly(entry),
				destructive: isDestructive(entry),
				group: toolGroup(entry.name),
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
