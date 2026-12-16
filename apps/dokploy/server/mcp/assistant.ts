import {
	type AssistantDenial,
	type AssistantMode,
	type AssistantPolicy,
	toolAllowed,
} from "@dokploy/server/services/abhash/agents/assistant";
import {
	redactForAssistant,
	redactText,
} from "@dokploy/server/services/abhash/agents/redact";
import { jsonSchema, type ToolSet, tool } from "ai";
import type { appRouter } from "@/server/api/root";
import { toolErrorMessage } from "./tool-errors";
import { type McpTool, TOOLS } from "./tools";

type Caller = ReturnType<(typeof appRouter)["createCaller"]>;

/**
 * The in-app assistant's tools: the same registry the MCP endpoint serves,
 * run through a tRPC caller built from the signed-in user's own session, so
 * the assistant can see and do exactly what that user can and nothing more.
 *
 * Ask offers read-only tools. Propose records every write for the user to
 * run. Act runs writes itself, except destructive ones and any the policy
 * marks, which wait for the user's approval in the panel.
 */

/**
 * A caller acting as the signed-in user. Built lazily: the root router imports
 * the router that uses this, so importing it at module load is a cycle, and
 * the explicit return type keeps that cycle out of that router's types.
 */
export const callerFor = async (ctx: unknown): Promise<Caller> => {
	const { appRouter } = await import("@/server/api/root");
	return appRouter.createCaller(ctx as never);
};

export const isReadOnly = (candidate: McpTool) =>
	candidate.annotations?.readOnlyHint === true;

const DESTRUCTIVE_NAME =
	/(delete|remove|stop|rollback|prune|secret|environment)/;

/**
 * Deletes, stops, removals, rollbacks, prunes and anything touching secrets
 * or variables. In Act mode these still wait for the person, whatever the
 * policy says.
 */
export const isDestructive = (candidate: McpTool) =>
	!isReadOnly(candidate) &&
	(candidate.annotations?.destructiveHint === true ||
		DESTRUCTIVE_NAME.test(candidate.name));

export const needsApproval = (candidate: McpTool, policy: AssistantPolicy) =>
	isDestructive(candidate) ||
	policy.approveAllWrites ||
	policy.approveTools.includes(candidate.name);

/** What the model may be offered at all in a mode, under a policy. */
export const assistantToolList = (
	mode: AssistantMode,
	policy: AssistantPolicy,
) =>
	TOOLS.filter(
		(entry) =>
			!entry.revealsSecrets &&
			toolAllowed(policy, entry.name) &&
			(mode !== "ask" || isReadOnly(entry)),
	);

// Tool results go back into the model's context; a whole fleet's worth of
// JSON would crowd out the conversation and slow every step down.
const MAX_RESULT_CHARS = 12_000;

export const clip = (value: unknown) => {
	const text = JSON.stringify(value) ?? "null";
	return text.length > MAX_RESULT_CHARS
		? `${text.slice(0, MAX_RESULT_CHARS)} … (truncated, ask for something narrower)`
		: text;
};

/** Masked and clipped: the only form a tool result reaches the model in. */
export const forModel = (value: unknown) => clip(redactForAssistant(value));

export const errorText = (error: unknown, needs?: string) =>
	redactText(toolErrorMessage(error, needs));

export const describeAction = (name: string, args: Record<string, unknown>) => {
	const title = name.replaceAll("_", " ");
	const details = Object.entries(redactForAssistant(args))
		.map(
			([key, value]) =>
				`${key} ${typeof value === "string" ? value : JSON.stringify(value)}`,
		)
		.join(", ");
	const head = `${title[0]?.toUpperCase()}${title.slice(1)}`;
	return details ? `${head} · ${details}` : head;
};

export type ActionStatus =
	| "proposed"
	| "needs_approval"
	| "done"
	| "failed"
	| "blocked";

export interface AssistantAction {
	id?: string;
	tool: string;
	args: Record<string, unknown>;
	summary: string;
	destructive: boolean;
	status: ActionStatus;
	note?: string;
}

export interface ToolTrace {
	tool: string;
	ms: number;
	ok: boolean;
	id?: string;
	input?: Record<string, unknown>;
	output?: string;
}

export interface AssistantReply {
	reply: string;
	actions: AssistantAction[];
	tools: ToolTrace[];
	durationMs: number;
	mode: AssistantMode;
}

export interface AssistantToolOptions {
	mode: AssistantMode;
	policy: AssistantPolicy;
	actions: AssistantAction[];
	trace: ToolTrace[];
	/** Asked before each write runs on its own; a denial blocks it. */
	gate?: () => AssistantDenial | null;
	/** Called after each write the assistant ran itself, to audit it. */
	onAction?: (action: AssistantAction) => Promise<void> | void;
	/** Called when a write waits for the person, so the panel can show it now. */
	onPending?: (action: AssistantAction) => void;
}

/** Tool calls one request may make, across all its steps. */
export const toolCallBudget = (policy: AssistantPolicy) => policy.maxSteps * 3;

export const MODE_GUIDANCE: Record<AssistantMode, string> = {
	ask: "You are in Ask mode: look things up with your tools and answer. You have no tools that change anything; if the user wants a change, tell them how to make it or to switch to Propose or Act.",
	propose:
		"You are in Propose mode: look things up with your tools, and when the user asks for a change, call the matching tool. Those calls are not run; they appear to the user as proposals to confirm, so say what each will do.",
	act: "You are in Act mode: when the user asks for a change, call the matching tool and it runs right away as the user. Destructive steps (deletes, stops, removals, rollbacks, prunes, secrets and variables) and any the organization marks do not run: they wait for the user's approval in the panel, so say what you're waiting on. Check the result of each step before the next.",
};

export const buildAssistantTools = (
	caller: Caller,
	options: AssistantToolOptions,
): ToolSet => {
	const { mode, policy, actions, trace } = options;
	const tools: ToolSet = {};
	let calls = 0;
	const budget = toolCallBudget(policy);
	for (const entry of assistantToolList(mode, policy)) {
		const readOnly = isReadOnly(entry);
		const approval =
			!readOnly && (mode === "propose" || needsApproval(entry, policy));
		tools[entry.name] = tool({
			description: readOnly
				? entry.description
				: approval
					? `${entry.description} This does not run when you call it: the user sees it as a proposal and runs it, so explain what it will do.`
					: `${entry.description} This runs as soon as you call it.`,
			inputSchema: jsonSchema<Record<string, unknown>>(
				entry.inputSchema as Parameters<typeof jsonSchema>[0],
			),
			execute: async (args: Record<string, unknown>, { toolCallId }) => {
				calls += 1;
				if (calls > budget) {
					trace.push({ tool: entry.name, ms: 0, ok: false, id: toolCallId });
					return "Error: this request has used all its tool calls. Answer with what you have.";
				}
				const started = Date.now();
				if (!readOnly) {
					const action: AssistantAction = {
						id: toolCallId,
						tool: entry.name,
						args,
						summary: describeAction(entry.name, args),
						destructive: isDestructive(entry),
						status: approval
							? mode === "act"
								? "needs_approval"
								: "proposed"
							: "done",
					};
					if (approval) {
						actions.push(action);
						options.onPending?.(action);
						trace.push({ tool: entry.name, ms: 0, ok: true, id: toolCallId });
						return {
							status: "awaiting_confirmation",
							note: "Not run. The user has to approve it in the assistant panel.",
						};
					}
					const denial = options.gate?.();
					if (denial) {
						action.status = "blocked";
						action.note = denial.message;
						actions.push(action);
						await options.onAction?.(action);
						trace.push({ tool: entry.name, ms: 0, ok: false });
						return { status: "blocked", note: denial.message };
					}
					try {
						const result = await entry.run(caller, args);
						actions.push(action);
						await options.onAction?.(action);
						trace.push({
							tool: entry.name,
							ms: Date.now() - started,
							ok: true,
						});
						return forModel(result);
					} catch (error) {
						action.status = "failed";
						action.note = errorText(error, entry.needs);
						actions.push(action);
						await options.onAction?.(action);
						trace.push({
							tool: entry.name,
							ms: Date.now() - started,
							ok: false,
						});
						return `Error: ${action.note}`;
					}
				}
				try {
					const result = await entry.run(caller, args);
					trace.push({ tool: entry.name, ms: Date.now() - started, ok: true });
					return forModel(result);
				} catch (error) {
					trace.push({ tool: entry.name, ms: Date.now() - started, ok: false });
					return `Error: ${errorText(error, entry.needs)}`;
				}
			},
		});
	}
	return tools;
};
