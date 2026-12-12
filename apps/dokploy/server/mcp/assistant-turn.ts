import type {
	AssistantAttachment,
	AssistantMessageParts,
	AssistantStoredAction,
	AssistantToolCard,
} from "@dokploy/server/db/schema";
import {
	ASSISTANT_MESSAGE,
	type AssistantMode,
	type AssistantPolicy,
	actionCapDenial,
	MAX_ASSISTANT_STEPS,
	toolAllowed,
} from "@dokploy/server/services/abhash/agents/assistant";
import { redactForAssistant } from "@dokploy/server/services/abhash/agents/redact";
import {
	type AssistantMessage,
	appendMessage,
} from "@dokploy/server/services/abhash/agents/threads";
import type { ModelMessage, UserContent } from "ai";
import { parseMentions, plainMentions } from "@/lib/assistant/mentions";
import { supportsVision } from "@/lib/assistant/ui-guard";
import type { audit } from "@/server/api/utils/audit";
import {
	type AssistantAction,
	buildAssistantTools,
	callerFor,
	clip,
	errorText,
	MODE_GUIDANCE,
	type ToolTrace,
} from "./assistant";
import {
	buildUiTools,
	resolveMentions,
	type UiCall,
	uiToolNames,
} from "./assistant-ui";

export type AssistantStreamEvent =
	| { type: "start"; threadId: string; userMessage: AssistantMessage }
	| { type: "text"; delta: string }
	| { type: "tool"; card: AssistantToolCard }
	| { type: "tool-end"; id: string; ok: boolean; output: string; ms: number }
	| { type: "action"; action: AssistantStoredAction }
	| { type: "ui"; call: UiCall }
	| { type: "done"; message: AssistantMessage }
	| { type: "error"; message: string };

type AuditCtx = Parameters<typeof audit>[0];

/** A small push queue the model stream and the tools both write into. */
class Channel<T> {
	private items: T[] = [];
	private wake: (() => void) | null = null;
	private closed = false;
	push(item: T) {
		if (this.closed) return;
		this.items.push(item);
		this.wake?.();
	}
	close() {
		this.closed = true;
		this.wake?.();
	}
	async *drain() {
		while (true) {
			const item = this.items.shift();
			if (item !== undefined) {
				yield item;
				continue;
			}
			if (this.closed) return;
			await new Promise<void>((resolve) => {
				this.wake = resolve;
			});
			this.wake = null;
		}
	}
}

const HISTORY = 20;

const attachmentNote = (attachment: AssistantAttachment) =>
	attachment.kind === "text"
		? `\n\nAttached ${attachment.name}:\n\`\`\`\n${attachment.data.slice(0, 20_000)}\n\`\`\``
		: `\n\n(Attached image ${attachment.name}, which this model can't see.)`;

/** Earlier turns as the model reads them: names for mentions, a line for the tools used. */
export const historyForModel = (
	messages: Pick<AssistantMessage, "role" | "content" | "parts">[],
): ModelMessage[] =>
	messages.slice(-HISTORY).map((message) => {
		if (message.role === "user") {
			const notes = (message.parts.attachments ?? [])
				.map((attachment) =>
					attachment.kind === "text"
						? attachmentNote(attachment)
						: `\n\n(Attached image ${attachment.name}.)`,
				)
				.join("");
			return { role: "user", content: plainMentions(message.content) + notes };
		}
		const used = (message.parts.tools ?? []).map((card) => card.tool);
		const suffix = used.length ? `\n\n(Tools used: ${used.join(", ")})` : "";
		return {
			role: "assistant",
			content: (message.content || "(no answer)") + suffix,
		};
	});

const systemPrompt = (mode: AssistantMode, page: string, mentions: string) =>
	`You are Dokploy's in-app assistant, operating a self-hosted PaaS (projects, services, deployments, servers, backups, schedules, CI) on behalf of the signed-in person, with exactly their permissions.

${MODE_GUIDANCE[mode]}

Secret values (variables, passwords, keys, tokens) are masked as •••• before you see them. Never ask for them and never write •••• back as a value.

Use tools instead of guessing: never invent project, service or server names or ids. Start with list_projects when you need to find something. Keep answers short and practical, in Markdown (short paragraphs, lists, inline code for names and commands); never write HTML.

You can also see and use the person's screen with the ui_ tools: ui_look first, then point, scroll, open pages or press controls. A cursor shows the person what you do. Use the server tools for changes and the ui_ tools to show and guide. Only Dokploy's own pages; never external sites.

Current page: ${page || "(unknown)"}${mentions ? `\n\n${mentions}` : ""}`;

export interface TurnInput {
	ctx: AuditCtx & { user: { id: string } };
	threadId: string;
	history: AssistantMessage[];
	userMessage: AssistantMessage;
	mode: AssistantMode;
	policy: AssistantPolicy;
	actionsUsed: number;
	aiSettings: { name: string; model: string } & Record<string, unknown>;
	pageContext?: string;
	signal: AbortSignal;
	record: {
		action: (action: AssistantAction) => Promise<unknown>;
		ui: (call: UiCall, result: unknown) => Promise<unknown>;
		message: (metadata: Record<string, unknown>) => Promise<unknown>;
	};
}

export async function* runTurn(
	input: TurnInput,
): AsyncGenerator<AssistantStreamEvent> {
	const channel = new Channel<AssistantStreamEvent>();
	const cards = new Map<string, AssistantToolCard & { started: number }>();
	const actions: AssistantAction[] = [];
	const trace: ToolTrace[] = [];
	const stored: AssistantStoredAction[] = [];
	const started = Date.now();
	let text = "";
	let usage: AssistantMessageParts["usage"];
	let failure: string | undefined;
	let actionsUsed = input.actionsUsed;

	const caller = await callerFor(input.ctx);
	const mentionText = await resolveMentions(
		caller,
		parseMentions(input.userMessage.content),
	);
	const attachments = input.userMessage.parts.attachments ?? [];
	const vision = supportsVision(input.aiSettings.model);
	const userContent: UserContent = [
		{
			type: "text",
			text:
				plainMentions(input.userMessage.content) +
				attachments
					.filter((attachment) => attachment.kind === "text" || !vision)
					.map(attachmentNote)
					.join(""),
		},
		...(vision
			? attachments
					.filter((attachment) => attachment.kind === "image")
					.map((attachment) => ({
						type: "image" as const,
						image: attachment.data,
					}))
			: []),
	];

	const serverTools = buildAssistantTools(caller, {
		mode: input.mode,
		policy: input.policy,
		actions,
		trace,
		gate: () => actionCapDenial(input.policy.caps, actionsUsed),
		onPending: (action) => {
			const entry = toStored(action);
			stored.push(entry);
			channel.push({ type: "action", action: entry });
		},
		onAction: async (action) => {
			if (action.status === "done") actionsUsed += 1;
			stored.push(toStored(action));
			await input.record.action(action);
		},
	});
	const uiTools = toolAllowed(input.policy, "ui_look")
		? buildUiTools({
				names: uiToolNames(input.mode !== "ask"),
				userId: input.ctx.user.id,
				signal: input.signal,
				send: (call) => channel.push({ type: "ui", call }),
				onResult: input.record.ui,
			})
		: {};

	const pump = (async () => {
		try {
			const { selectAIProvider } = await import(
				"@dokploy/server/utils/ai/select-ai-provider"
			);
			const { streamText, stepCountIs } = await import("ai");
			const provider = await selectAIProvider(input.aiSettings as never);
			const result = streamText({
				model: provider(input.aiSettings.model),
				system: systemPrompt(input.mode, input.pageContext ?? "", mentionText),
				messages: [
					...historyForModel(input.history),
					{ role: "user", content: userContent },
				],
				tools: { ...serverTools, ...uiTools },
				stopWhen: stepCountIs(
					Math.min(input.policy.maxSteps, MAX_ASSISTANT_STEPS),
				),
				abortSignal: input.signal,
			});
			for await (const part of result.fullStream) {
				if (part.type === "text-delta") {
					text += part.text;
					channel.push({ type: "text", delta: part.text });
				} else if (part.type === "tool-call") {
					const card = {
						id: part.toolCallId,
						tool: part.toolName,
						input: redactForAssistant(
							(part.input ?? {}) as Record<string, unknown>,
						),
						ui: part.toolName.startsWith("ui_"),
						started: Date.now(),
					};
					cards.set(card.id, card);
					const { started: _, ...visible } = card;
					channel.push({ type: "tool", card: visible });
				} else if (part.type === "tool-result" || part.type === "tool-error") {
					const card = cards.get(part.toolCallId);
					if (!card) continue;
					const output =
						part.type === "tool-result"
							? typeof part.output === "string"
								? part.output
								: clip(redactForAssistant(part.output))
							: `Error: ${errorText(part.error)}`;
					const reportedFailure =
						part.type === "tool-result" &&
						typeof part.output === "object" &&
						part.output !== null &&
						(part.output as { ok?: unknown }).ok === false;
					card.ok =
						part.type === "tool-result" &&
						!reportedFailure &&
						!/^"?Error:/.test(output);
					card.output = output.slice(0, 4000);
					card.ms = Date.now() - card.started;
					channel.push({
						type: "tool-end",
						id: card.id,
						ok: card.ok,
						output: card.output,
						ms: card.ms,
					});
				} else if (part.type === "finish") {
					usage = {
						inputTokens: part.totalUsage.inputTokens,
						outputTokens: part.totalUsage.outputTokens,
						totalTokens: part.totalUsage.totalTokens,
					};
				} else if (part.type === "error") {
					failure = errorText(part.error);
				}
			}
		} catch (error) {
			if (!input.signal.aborted) failure = errorText(error);
		} finally {
			channel.close();
		}
	})();

	// Saved apart from the stream: when the person stops, the stream is closed
	// mid-yield and nothing after the loop below would run.
	const saved = pump.then(async () => {
		const parts: AssistantMessageParts = {
			tools: [...cards.values()].map(({ started: _, ...card }) => card),
			actions: stored,
			usage,
			model: input.aiSettings.model,
			durationMs: Date.now() - started,
			stopped: input.signal.aborted || undefined,
			error: failure,
		};
		const message = await appendMessage(
			input.threadId,
			"assistant",
			text,
			parts,
		);
		await input.record.message({
			kind: ASSISTANT_MESSAGE,
			mode: input.mode,
			provider: input.aiSettings.name,
			tokens: usage?.totalTokens ?? 0,
			tools: parts.tools?.map((card) => card.tool) ?? [],
			proposed: stored.filter(
				(action) =>
					action.status === "proposed" || action.status === "needs_approval",
			).length,
			stopped: parts.stopped ?? false,
		});
		return message;
	});
	saved.catch((error) =>
		console.error("Couldn't save the assistant's answer", error),
	);

	for await (const event of channel.drain()) yield event;
	const message = await saved;
	if (failure && !text) yield { type: "error", message: failure };
	yield { type: "done", message };
}

const toStored = (action: AssistantAction): AssistantStoredAction => ({
	id: action.id ?? `${action.tool}-${Date.now()}`,
	tool: action.tool,
	args: action.args,
	summary: action.summary,
	destructive: action.destructive,
	status: action.status,
	note: action.note,
});
