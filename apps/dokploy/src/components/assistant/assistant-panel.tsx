import {
	Bot,
	Hammer,
	History,
	LifeBuoy,
	Maximize2,
	Minimize2,
	MousePointer2,
	Rocket,
	ScrollText,
	SquarePen,
	X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { expandSlash } from "~/lib/assistant/slash";
import { supportsVision } from "~/lib/assistant/ui-guard";
import { cn } from "~/lib/utils";
import { api, type RouterOutputs } from "~/utils/api";
import { useAssistantDock } from "./assistant-context";
import { Composer } from "./composer";
import { UiApprovalCard } from "./message-parts";
import { MessageView, Thinking } from "./message-view";
import { ThreadList } from "./thread-list";
import { useAssistantChat } from "./use-assistant-chat";

type Mode = RouterOutputs["assistant"]["state"]["mode"];

const MODES: { value: Mode; label: string; help: string }[] = [
	{
		value: "ask",
		label: "Ask",
		help: "Looks things up with your access. Changes nothing.",
	},
	{
		value: "propose",
		label: "Propose",
		help: "Changes wait for you to run them.",
	},
	{
		value: "act",
		label: "Act",
		help: "Makes changes with your access. Deletes and stops wait for you.",
	},
];

const EXAMPLES = [
	{ icon: LifeBuoy, text: "What's failing right now, and why?" },
	{ icon: Rocket, text: "Deploy the service on this page" },
	{ icon: MousePointer2, text: "Show me where to add a domain" },
	{ icon: Hammer, text: "/explain-ci" },
	{ icon: ScrollText, text: "Which servers are low on disk?" },
];

const MODEL_KEY = "assistant.model";

const HeaderButton = ({
	label,
	onClick,
	children,
	pressed,
}: {
	label: string;
	onClick: () => void;
	children: React.ReactNode;
	pressed?: boolean;
}) => (
	<button
		type="button"
		aria-label={label}
		title={label}
		aria-pressed={pressed}
		onClick={onClick}
		className={cn(
			"t-press grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors duration-100 hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2",
			pressed && "bg-muted text-foreground",
		)}
	>
		{children}
	</button>
);

const ChatSkeleton = () => (
	<div className="flex flex-col gap-5 px-4 py-4" aria-hidden>
		<span className="h-9 w-2/3 self-end animate-pulse rounded-2xl bg-muted" />
		<div className="flex flex-col gap-2">
			<span className="h-7 w-full animate-pulse rounded-lg bg-muted/70" />
			<Thinking />
		</div>
		<span className="h-9 w-1/2 self-end animate-pulse rounded-2xl bg-muted" />
		<Thinking />
	</div>
);

export const AssistantPanel = () => {
	const dock = useAssistantDock();
	const utils = api.useUtils();
	const { data: providers } = api.ai.getEnabledProviders.useQuery(undefined, {
		enabled: dock.open,
	});
	const { data: state } = api.assistant.state.useQuery(undefined, {
		enabled: dock.open,
	});
	const { data: threads } = api.assistant.threads.list.useQuery(undefined, {
		enabled: dock.open && !state?.blocked,
	});
	const setMode = api.assistant.setMode.useMutation();
	const [aiId, setAiId] = useState(
		() =>
			(typeof window !== "undefined" &&
				window.localStorage.getItem(MODEL_KEY)) ||
			"",
	);
	const [view, setView] = useState<"chat" | "history">("chat");
	const effectiveAiId =
		providers?.find((provider) => provider.aiId === aiId)?.aiId ??
		providers?.[0]?.aiId ??
		"";
	const model = providers?.find((p) => p.aiId === effectiveAiId)?.model;
	const chat = useAssistantChat({
		aiId: effectiveAiId,
		approveAllWrites: state?.approveAllWrites ?? false,
		onActing: dock.setActing,
	});
	const scroller = useRef<HTMLDivElement>(null);
	const pinned = useRef(true);

	const blocked = state?.blocked ?? null;
	const mode = state?.mode ?? "ask";
	const allowed = MODES.filter((entry) => state?.modes.includes(entry.value));
	const title =
		threads?.find((thread) => thread.id === chat.threadId)?.title ?? "New chat";
	const lastAnswer = [...chat.messages]
		.reverse()
		.find((m) => m.role === "assistant");

	const { setStreaming } = dock;
	useEffect(() => setStreaming(chat.streaming), [chat.streaming, setStreaming]);

	useEffect(() => {
		const element = scroller.current;
		if (element && pinned.current) element.scrollTop = element.scrollHeight;
	}, [chat.messages, chat.approval]);

	const changeMode = async (next: Mode) => {
		if (next === mode) return;
		utils.assistant.state.setData(undefined, (old) =>
			old ? { ...old, mode: next } : old,
		);
		await setMode.mutateAsync({ mode: next }).catch((error: Error) => {
			toast.error(error.message);
		});
		await utils.assistant.state.invalidate();
	};

	const sendText = (
		text: string,
		attachments: Parameters<typeof chat.send>[0]["attachments"] = [],
	) => {
		const slash = expandSlash(text);
		if (slash && !slash.prompt) {
			chat.newChat();
			return;
		}
		pinned.current = true;
		setView("chat");
		chat.send({ text: slash?.prompt ?? text, attachments });
	};

	const caps = state?.caps;
	const usage = state?.usage;
	const usageLine = [
		caps?.messages != null && usage
			? `${usage.messages} of ${caps.messages} messages`
			: null,
		caps?.tokens != null && usage
			? `${usage.tokens.toLocaleString()} of ${caps.tokens.toLocaleString()} tokens`
			: null,
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<div className="flex h-full min-h-0 flex-col">
			<header className="flex h-12 shrink-0 items-center gap-1 border-b border-border/70 px-2 pl-3">
				<span className="grid size-6 shrink-0 place-items-center rounded-md bg-violet-500/10 text-violet-500">
					<Bot className="size-3.5" />
				</span>
				<h2
					className="min-w-0 flex-1 truncate px-1.5 text-sm font-medium"
					title={title}
				>
					{view === "history" ? "Chats" : title}
				</h2>
				<HeaderButton
					label="Chats"
					pressed={view === "history"}
					onClick={() =>
						setView((was) => (was === "history" ? "chat" : "history"))
					}
				>
					<History className="size-4" />
				</HeaderButton>
				<HeaderButton
					label="New chat"
					onClick={() => {
						chat.newChat();
						setView("chat");
					}}
				>
					<SquarePen className="size-4" />
				</HeaderButton>
				<HeaderButton
					label={dock.fullscreen ? "Dock to the side" : "Full screen"}
					onClick={() => dock.setFullscreen(!dock.fullscreen)}
				>
					{dock.fullscreen ? (
						<Minimize2 className="size-4" />
					) : (
						<Maximize2 className="size-4" />
					)}
				</HeaderButton>
				<HeaderButton
					label="Close the assistant (Ctrl+I)"
					onClick={() => dock.setOpen(false)}
				>
					<X className="size-4" />
				</HeaderButton>
			</header>

			{view === "history" ? (
				<div className="flex min-h-0 flex-1 flex-col pt-3">
					<ThreadList
						activeId={chat.threadId}
						onOpen={(id) => {
							void chat.load(id);
							setView("chat");
						}}
						onDeleted={(id) => {
							if (id === chat.threadId) chat.newChat();
						}}
					/>
				</div>
			) : (
				<div
					ref={scroller}
					onScroll={(event) => {
						const element = event.currentTarget;
						pinned.current =
							element.scrollHeight - element.scrollTop - element.clientHeight <
							80;
					}}
					className={cn(
						"min-h-0 flex-1 overflow-y-auto",
						dock.fullscreen && "mx-auto w-full max-w-3xl",
					)}
				>
					{!state ? (
						<ChatSkeleton />
					) : blocked ? (
						<div className="m-4 flex flex-col gap-2 rounded-xl border border-dashed border-border px-4 py-6">
							<span className="grid size-9 place-items-center rounded-lg bg-muted text-muted-foreground">
								<Bot className="size-4" />
							</span>
							<p className="text-sm font-medium">{blocked}</p>
							<p className="text-[13px] text-muted-foreground">
								Ask an admin to change the assistant settings in Settings,
								Agents if you need it.
							</p>
						</div>
					) : chat.loading ? (
						<ChatSkeleton />
					) : chat.messages.length === 0 ? (
						<div className="flex flex-col gap-4 px-4 py-6">
							<div className="flex flex-col gap-1">
								<p className="text-base font-medium">What should we look at?</p>
								<p className="text-[13px] leading-5 text-muted-foreground">
									It reads and changes Dokploy with your access, and can point
									at and press things on this page. You'll see a cursor when it
									does. Press Esc to stop it.
								</p>
							</div>
							<ul className="flex flex-col gap-1.5">
								{EXAMPLES.map((example) => (
									<li key={example.text}>
										<button
											type="button"
											onClick={() => sendText(example.text)}
											disabled={!effectiveAiId}
											className="t-press t-tile-enter flex w-full items-center gap-2.5 rounded-xl border border-border/70 bg-card/40 px-3 py-2.5 text-left text-sm transition-colors duration-100 hover:-translate-y-px hover:border-border disabled:opacity-50"
										>
											<example.icon className="size-4 shrink-0 text-muted-foreground" />
											{example.text === "/explain-ci"
												? "Explain the last failed CI job"
												: example.text}
										</button>
									</li>
								))}
							</ul>
							{providers && providers.length === 0 && (
								<p className="rounded-lg bg-amber-500/10 px-3 py-2 text-[13px] text-amber-700 dark:text-amber-400">
									No AI provider yet. Add one in Settings, AI providers.
								</p>
							)}
							<p className="text-[11px] text-muted-foreground">
								Type / for commands, @ for a project, service or server. Ctrl+I
								opens and closes this panel.
							</p>
						</div>
					) : (
						<div className="flex flex-col gap-5 px-4 py-4">
							{chat.messages.map((message) => (
								<MessageView
									key={message.id}
									message={message}
									busy={chat.streaming}
									isLastAnswer={message.id === lastAnswer?.id}
									onEdit={(text) =>
										chat.send({ text, editMessageId: message.id })
									}
									onRegenerate={() => chat.send({ regenerate: true })}
									onActionSettled={(actionId, patch) =>
										chat.setMessages((list) =>
											list.map((entry) =>
												entry.id === message.id
													? {
															...entry,
															parts: {
																...entry.parts,
																actions: entry.parts.actions?.map((action) =>
																	action.id === actionId
																		? { ...action, ...patch }
																		: action,
																),
															},
														}
													: entry,
											),
										)
									}
								/>
							))}
							{chat.approval && (
								<UiApprovalCard
									summary={chat.approval.summary}
									onDecide={chat.approval.resolve}
								/>
							)}
						</div>
					)}
				</div>
			)}

			{view === "chat" && (
				<div
					className={cn(
						"shrink-0",
						dock.fullscreen && "mx-auto w-full max-w-3xl",
					)}
				>
					{dock.acting && (
						<div className="mx-3 mb-1 flex items-center gap-2 rounded-lg bg-violet-500/10 px-3 py-1.5 text-xs text-violet-600 dark:text-violet-400">
							<MousePointer2 className="size-3.5" />
							<span className="flex-1">
								Using the page. Press Esc to take over.
							</span>
							<button
								type="button"
								onClick={chat.stop}
								className="font-medium underline-offset-2 hover:underline"
							>
								Stop
							</button>
						</div>
					)}
					<Composer
						disabled={!!blocked || !state}
						streaming={chat.streaming}
						vision={supportsVision(model)}
						onSend={(text, attachments) => sendText(text, attachments)}
						onStop={chat.stop}
						onSlashNew={chat.newChat}
						footer={
							<>
								<Select
									value={effectiveAiId}
									onValueChange={(value) => {
										setAiId(value);
										window.localStorage.setItem(MODEL_KEY, value);
									}}
									disabled={!providers || providers.length === 0}
								>
									<SelectTrigger
										size="sm"
										aria-label="Model"
										className="h-7 max-w-40 min-w-0 border-none bg-transparent px-2 text-xs shadow-none hover:bg-muted"
									>
										<SelectValue placeholder="Model" />
									</SelectTrigger>
									<SelectContent>
										{providers?.map((provider) => (
											<SelectItem key={provider.aiId} value={provider.aiId}>
												{provider.name} · {provider.model}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								{allowed.length > 1 && !blocked && (
									<Tabs
										value={mode}
										onValueChange={(value) => changeMode(value as Mode)}
									>
										<TabsList
											variant="segmented"
											aria-label="Mode"
											className="h-7"
										>
											{allowed.map((entry) => (
												<TabsTrigger
													key={entry.value}
													value={entry.value}
													title={entry.help}
													className="px-2 text-xs"
												>
													{entry.label}
												</TabsTrigger>
											))}
										</TabsList>
									</Tabs>
								)}
							</>
						}
					/>
					{usageLine && (
						<p className="-mt-1 px-4 pb-2 text-[11px] text-muted-foreground tabular-nums">
							Today: {usageLine}
							{state?.level === "read" ? " · read-only for you" : ""}
						</p>
					)}
				</div>
			)}
		</div>
	);
};
