import { useRouterState } from "@tanstack/react-router";
import {
	Bot,
	Check,
	Loader2,
	Play,
	Send,
	ShieldAlert,
	Wrench,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AssistantMarkdown } from "~/components/shared/assistant-markdown";
import { Button } from "~/components/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "~/components/ui/select";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
	SheetTrigger,
} from "~/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { Textarea } from "~/components/ui/textarea";
import { api, type RouterOutputs } from "~/utils/api";

type ChatResult = RouterOutputs["assistant"]["chat"];
type Action = ChatResult["actions"][number];
type Mode = ChatResult["mode"];
type ChatMessage = {
	role: "user" | "assistant";
	content: string;
	tools?: ChatResult["tools"];
	actions?: Action[];
	durationMs?: number;
};

const MODES: { value: Mode; label: string; help: string }[] = [
	{
		value: "ask",
		label: "Ask",
		help: "Looks things up with your access. Changes nothing.",
	},
	{
		value: "propose",
		label: "Propose",
		help: "Looks things up with your access. Changes wait for you to run them.",
	},
	{
		value: "act",
		label: "Act",
		help: "Makes changes with your access. Deletes, stops and secret changes wait for your approval.",
	},
];

const STATUS_TEXT: Partial<Record<Action["status"], string>> = {
	done: "Ran",
	failed: "Failed",
	blocked: "Not run",
};

const ActionRow = ({
	action,
	onRunning,
}: {
	action: Action;
	onRunning: (delta: number) => void;
}) => {
	const runAction = api.assistant.runAction.useMutation();
	const utils = api.useUtils();
	const [state, setState] = useState<"idle" | "done" | "failed">("idle");
	const waiting =
		action.status === "proposed" || action.status === "needs_approval";
	const settled = !waiting || state !== "idle";
	const label =
		state === "done"
			? "Ran"
			: state === "failed"
				? "Failed"
				: (STATUS_TEXT[action.status] ?? null);

	return (
		<div className="mt-2 flex flex-col gap-1 rounded-md bg-muted/40 px-2.5 py-2 text-xs text-foreground">
			<div className="flex items-center gap-2">
				{action.destructive && waiting && state === "idle" && (
					<ShieldAlert
						className="size-3.5 shrink-0 text-destructive"
						aria-label="Destructive"
					/>
				)}
				<span
					className="min-w-0 flex-1 truncate font-mono"
					title={action.summary}
				>
					{action.summary}
				</span>
				{settled ? (
					<span
						className={
							label === "Ran"
								? "flex shrink-0 items-center gap-1 text-muted-foreground"
								: "shrink-0 text-destructive"
						}
					>
						{label === "Ran" && <Check className="size-3" />}
						{label}
					</span>
				) : (
					<Button
						size="xs"
						variant={action.destructive ? "destructive" : "default"}
						isLoading={runAction.isPending}
						onClick={async () => {
							onRunning(1);
							try {
								await runAction.mutateAsync({
									tool: action.tool,
									args: action.args,
								});
								setState("done");
								toast.success(`Ran ${action.tool.replaceAll("_", " ")}`);
							} catch (error) {
								setState("failed");
								toast.error(
									error instanceof Error ? error.message : "The action failed",
								);
							} finally {
								onRunning(-1);
								await utils.assistant.state.invalidate();
							}
						}}
					>
						<Play className="size-3" />
						{action.status === "needs_approval" ? "Approve" : "Run"}
					</Button>
				)}
			</div>
			{action.note && (
				<p className="text-[11px] text-muted-foreground">{action.note}</p>
			)}
		</div>
	);
};

/**
 * The assistant panel on every page. It acts as the signed-in person within
 * the organization's assistant policy; the mode is saved per person.
 */
export const AiSidebar = () => {
	const pathname = useRouterState({
		select: (s) => (s.resolvedLocation ?? s.location).pathname,
	});
	const utils = api.useUtils();
	const [open, setOpen] = useState(false);
	const { data: providers } = api.ai.getEnabledProviders.useQuery();
	const { data: state } = api.assistant.state.useQuery(undefined, {
		enabled: open,
	});
	const chat = api.assistant.chat.useMutation();
	const setMode = api.assistant.setMode.useMutation();
	const [actionRunning, setActionRunning] = useState(0);

	const [aiId, setAiId] = useState<string>("");
	const [input, setInput] = useState("");
	const [messages, setMessages] = useState<ChatMessage[]>([]);

	const effectiveAiId = aiId || providers?.[0]?.aiId || "";
	const mode = state?.mode ?? "ask";
	const allowed = MODES.filter((entry) => state?.modes.includes(entry.value));
	const working = chat.isPending || actionRunning > 0;
	const blocked = state?.blocked ?? null;

	const changeMode = async (next: Mode) => {
		if (next === mode) return;
		utils.assistant.state.setData(undefined, (old) =>
			old ? { ...old, mode: next } : old,
		);
		try {
			await setMode.mutateAsync({ mode: next });
		} catch (error) {
			toast.error(
				error instanceof Error ? error.message : "Couldn't change the mode",
			);
		} finally {
			await utils.assistant.state.invalidate();
		}
	};

	const send = async () => {
		const text = input.trim();
		if (!text || chat.isPending) return;
		if (!effectiveAiId) {
			toast.error("Add an AI provider in Settings → AI provider first");
			return;
		}
		const next = [...messages, { role: "user" as const, content: text }];
		setMessages(next);
		setInput("");
		try {
			const res = await chat.mutateAsync({
				aiId: effectiveAiId,
				message: text,
				pageContext: `The user is currently on the page: ${pathname}`,
				history: messages
					.slice(-10)
					.map(({ role, content }) => ({ role, content })),
			});
			setMessages([
				...next,
				{
					role: "assistant",
					content: res.reply,
					tools: res.tools,
					actions: res.actions,
					durationMs: res.durationMs,
				},
			]);
		} catch (error) {
			setMessages([
				...next,
				{
					role: "assistant",
					content:
						error instanceof Error ? error.message : "Something went wrong.",
				},
			]);
		} finally {
			await utils.assistant.state.invalidate();
		}
	};

	const caps = state?.caps;
	const usage = state?.usage;
	const usageLine = [
		caps?.messages != null && usage
			? `${usage.messages} of ${caps.messages} messages`
			: null,
		caps?.actions != null && usage && mode === "act"
			? `${usage.actions} of ${caps.actions} actions`
			: null,
		caps?.tokens != null && usage
			? `${usage.tokens.toLocaleString()} of ${caps.tokens.toLocaleString()} tokens`
			: null,
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<Sheet open={open} onOpenChange={setOpen}>
			<SheetTrigger asChild>
				<Button
					variant="outline"
					size="icon"
					className="fixed bottom-4 right-4 z-40 rounded-full shadow-md"
					aria-label="Open the assistant"
				>
					<Bot className="size-5" />
				</Button>
			</SheetTrigger>
			<SheetContent
				side="right"
				data-working={working}
				aria-busy={working}
				className="assistant-edge flex w-full flex-col gap-0 sm:max-w-md"
			>
				{/* The sheet's own close button sits at top-3 right-3. */}
				<SheetHeader className="gap-0.5 px-4 pt-4 pr-12 pb-3">
					<SheetTitle className="flex items-center gap-2">
						<Bot className="size-4" /> Assistant
					</SheetTitle>
					<SheetDescription>
						{blocked ?? MODES.find((entry) => entry.value === mode)?.help}
					</SheetDescription>
				</SheetHeader>

				<div className="flex flex-wrap items-center gap-2 px-4 pb-3">
					<Select
						value={effectiveAiId}
						onValueChange={setAiId}
						disabled={!providers || providers.length === 0}
					>
						<SelectTrigger className="min-w-0 flex-1 basis-40">
							<SelectValue placeholder="AI provider" />
						</SelectTrigger>
						<SelectContent>
							{providers?.map((p) => (
								<SelectItem key={p.aiId} value={p.aiId}>
									{p.name} ({p.model})
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{allowed.length > 1 && !blocked && (
						<Tabs
							value={mode}
							onValueChange={(value) => changeMode(value as Mode)}
						>
							<TabsList variant="segmented" aria-label="Mode">
								{allowed.map((entry) => (
									<TabsTrigger key={entry.value} value={entry.value}>
										{entry.label}
									</TabsTrigger>
								))}
							</TabsList>
						</Tabs>
					)}
				</div>

				<div className="mx-4 min-h-0 flex-1 space-y-3 overflow-y-auto rounded-md bg-muted/40 p-3 text-sm">
					{messages.length === 0 ? (
						<p className="text-muted-foreground">
							{blocked
								? "Ask an admin to change the assistant settings if you need it."
								: "Ask about this page, your deployments, backups, schedules, or how to do something in Dokploy."}
						</p>
					) : (
						messages.map((m, i) => (
							<div
								key={`${m.role}-${i}`}
								className={
									m.role === "user"
										? "whitespace-pre-wrap rounded-md bg-muted px-2.5 py-1.5 text-foreground"
										: "text-foreground"
								}
							>
								{m.role === "user" ? (
									m.content
								) : (
									<AssistantMarkdown>{m.content}</AssistantMarkdown>
								)}
								{!!m.tools?.length && (
									<div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
										<Wrench className="size-3" />
										{m.tools.map((t, index) => (
											<span
												key={`${t.tool}-${index}`}
												className={
													t.ok
														? "rounded bg-muted px-1.5 py-0.5"
														: "rounded bg-red-500/10 px-1.5 py-0.5 text-red-500"
												}
											>
												{t.tool}
												{t.ms ? ` ${t.ms}ms` : ""}
											</span>
										))}
										{m.durationMs !== undefined && (
											<span>· {(m.durationMs / 1000).toFixed(1)}s</span>
										)}
									</div>
								)}
								{m.actions?.map((action, index) => (
									<ActionRow
										key={`${i}-${index}`}
										action={action}
										onRunning={(delta) =>
											setActionRunning((count) => count + delta)
										}
									/>
								))}
							</div>
						))
					)}
				</div>

				<div className="flex flex-col gap-1.5 px-4 pt-3 pb-4">
					<div className="flex items-end gap-2">
						<Textarea
							value={input}
							onChange={(e) => setInput(e.target.value)}
							placeholder="Ask the assistant…"
							disabled={!!blocked}
							className="min-h-[44px] max-h-32 resize-none"
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.shiftKey) {
									e.preventDefault();
									send();
								}
							}}
						/>
						<Button
							onClick={send}
							disabled={chat.isPending || !!blocked}
							size="icon"
							aria-label="Send"
						>
							{chat.isPending ? (
								<Loader2 className="size-4 animate-spin" />
							) : (
								<Send className="size-4" />
							)}
						</Button>
					</div>
					{usageLine && (
						<p className="text-[11px] text-muted-foreground tabular-nums">
							Today: {usageLine}
						</p>
					)}
				</div>
			</SheetContent>
		</Sheet>
	);
};
