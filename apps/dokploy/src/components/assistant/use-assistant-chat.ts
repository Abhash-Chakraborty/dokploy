import type {
	AssistantAttachment,
	AssistantMessageParts,
	AssistantToolCard,
} from "@dokploy/server/db/schema";
import type { AssistantMessage } from "@dokploy/server/services/abhash/agents/threads";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { AssistantStreamEvent } from "@/server/mcp/assistant-turn";
import { isUiTool } from "~/lib/assistant/ui-guard";
import { api } from "~/utils/api";
import { cursorStore, runUiCall } from "./ui-agent";

export type ChatMessage = Pick<
	AssistantMessage,
	"id" | "role" | "content" | "position"
> & {
	parts: AssistantMessageParts;
	streaming?: boolean;
};

export type UiApproval = {
	id: string;
	summary: string;
	resolve: (approved: boolean) => void;
};

const THREAD_KEY = "assistant.thread";
const DRAFT = "draft";

export const useAssistantChat = (options: {
	aiId: string;
	approveAllWrites: boolean;
	onActing: (acting: boolean) => void;
}) => {
	const utils = api.useUtils();
	const router = useRouter();
	const pathname = useRouterState({
		select: (s) => (s.resolvedLocation ?? s.location).pathname,
	});
	const [threadId, setThreadIdState] = useState<string | null>(() =>
		typeof window === "undefined"
			? null
			: window.localStorage.getItem(THREAD_KEY),
	);
	const [messages, setMessages] = useState<ChatMessage[]>([]);
	const [loading, setLoading] = useState(false);
	const [streaming, setStreaming] = useState(false);
	const [approval, setApproval] = useState<UiApproval | null>(null);
	const subscription = useRef<{ unsubscribe: () => void } | null>(null);
	const uiAbort = useRef<AbortController | null>(null);
	const optionsRef = useRef(options);
	optionsRef.current = options;
	const uiQueue = useRef(Promise.resolve());

	const setThreadId = useCallback((id: string | null) => {
		setThreadIdState(id);
		if (id) window.localStorage.setItem(THREAD_KEY, id);
		else window.localStorage.removeItem(THREAD_KEY);
	}, []);

	const load = useCallback(
		async (id: string) => {
			setLoading(true);
			try {
				const thread = await utils.assistant.threads.get.fetch({ id });
				setMessages(thread.messages);
				setThreadId(id);
			} catch {
				setThreadId(null);
				setMessages([]);
			} finally {
				setLoading(false);
			}
		},
		[utils, setThreadId],
	);

	useEffect(() => {
		if (threadId && messages.length === 0) void load(threadId);
	}, []);

	const patchDraft = (patch: (draft: ChatMessage) => ChatMessage) =>
		setMessages((list) =>
			list.map((message) => (message.id === DRAFT ? patch(message) : message)),
		);

	const ask = useCallback(
		(summary: string, signal: AbortSignal) =>
			new Promise<boolean>((resolve) => {
				const id = `${Date.now()}`;
				const settle = (approved: boolean) => {
					setApproval((was) => (was?.id === id ? null : was));
					resolve(approved);
				};
				signal.addEventListener("abort", () => settle(false), { once: true });
				setApproval({ id, summary, resolve: settle });
			}),
		[],
	);

	const stopUi = useCallback(() => {
		uiAbort.current?.abort();
		uiAbort.current = null;
		cursorStore.hide();
		optionsRef.current.onActing(false);
	}, []);

	const runUi = (event: Extract<AssistantStreamEvent, { type: "ui" }>) => {
		const { call } = event;
		uiQueue.current = uiQueue.current.then(async () => {
			if (!isUiTool(call.tool)) return;
			uiAbort.current ??= new AbortController();
			optionsRef.current.onActing(true);
			const result = await runUiCall(call.tool, call.input, {
				signal: uiAbort.current.signal,
				navigate: (path) => router.history.push(path),
				ask,
				approveAllWrites: optionsRef.current.approveAllWrites,
			});
			await utils.client.assistant.uiResult
				.mutate({ callId: call.id, result })
				.catch(() => undefined);
		});
	};

	const finish = useCallback(() => {
		subscription.current = null;
		setStreaming(false);
		void uiQueue.current.then(() => {
			cursorStore.hide();
			uiAbort.current = null;
			optionsRef.current.onActing(false);
		});
		void utils.assistant.threads.list.invalidate();
		void utils.assistant.state.invalidate();
	}, [utils]);

	const onEvent = (event: AssistantStreamEvent) => {
		switch (event.type) {
			case "start":
				setThreadId(event.threadId);
				setMessages((list) => {
					const kept = list.filter(
						(message) =>
							message.id !== DRAFT &&
							message.position < event.userMessage.position,
					);
					return [
						...kept,
						event.userMessage,
						{
							id: DRAFT,
							role: "assistant",
							content: "",
							position: event.userMessage.position + 1,
							parts: { tools: [], actions: [] },
							streaming: true,
						},
					];
				});
				break;
			case "text":
				patchDraft((draft) => ({
					...draft,
					content: draft.content + event.delta,
				}));
				break;
			case "tool":
				patchDraft((draft) => ({
					...draft,
					parts: {
						...draft.parts,
						tools: [...(draft.parts.tools ?? []), event.card],
					},
				}));
				break;
			case "tool-end":
				patchDraft((draft) => ({
					...draft,
					parts: {
						...draft.parts,
						tools: (draft.parts.tools ?? []).map(
							(card): AssistantToolCard =>
								card.id === event.id
									? {
											...card,
											ok: event.ok,
											output: event.output,
											ms: event.ms,
										}
									: card,
						),
					},
				}));
				break;
			case "action":
				patchDraft((draft) => ({
					...draft,
					parts: {
						...draft.parts,
						actions: [...(draft.parts.actions ?? []), event.action],
					},
				}));
				break;
			case "ui":
				runUi(event);
				break;
			case "done":
				setMessages((list) =>
					list.map((message) =>
						message.id === DRAFT ? event.message : message,
					),
				);
				break;
			case "error":
				patchDraft((draft) => ({
					...draft,
					parts: { ...draft.parts, error: event.message },
				}));
				break;
		}
	};

	const send = useCallback(
		(input: {
			text?: string;
			attachments?: AssistantAttachment[];
			editMessageId?: string;
			regenerate?: boolean;
		}) => {
			if (subscription.current) return;
			if (!optionsRef.current.aiId) {
				toast.error("Add an AI provider in Settings, AI providers first");
				return;
			}
			setStreaming(true);
			subscription.current = utils.client.assistant.send.subscribe(
				{
					threadId: threadId ?? undefined,
					aiId: optionsRef.current.aiId,
					text: input.text ?? "",
					attachments: input.attachments ?? [],
					editMessageId: input.editMessageId,
					regenerate: input.regenerate,
					pageContext: `The person is on ${pathname}`,
				},
				{
					onData: (event) => onEvent(event as AssistantStreamEvent),
					onError: (error) => {
						toast.error(error.message);
						setMessages((list) =>
							list.map((message) =>
								message.id === DRAFT
									? {
											...message,
											streaming: false,
											parts: { ...message.parts, error: error.message },
										}
									: message,
							),
						);
						finish();
					},
					onComplete: finish,
				},
			);
		},
		[threadId, pathname, utils, finish],
	);

	const stop = useCallback(() => {
		subscription.current?.unsubscribe();
		stopUi();
		setApproval(null);
		finish();
		setMessages((list) =>
			list.map((message) =>
				message.id === DRAFT
					? {
							...message,
							streaming: false,
							parts: { ...message.parts, stopped: true },
						}
					: message,
			),
		);
		const id = threadId;
		// The server saves the stopped answer a moment later; reload for its id.
		if (id) setTimeout(() => void load(id), 800);
	}, [stopUi, finish, threadId, load]);

	const newChat = useCallback(() => {
		if (subscription.current) stop();
		setThreadId(null);
		setMessages([]);
	}, [stop, setThreadId]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape" && uiAbort.current) stop();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [stop]);

	useEffect(() => () => subscription.current?.unsubscribe(), []);

	return {
		threadId,
		messages,
		loading,
		streaming,
		approval,
		send,
		stop,
		newChat,
		load,
		setMessages,
	};
};
