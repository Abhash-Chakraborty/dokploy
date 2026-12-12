import type {
	AssistantStoredAction,
	AssistantToolCard,
} from "@dokploy/server/db/schema";
import {
	Check,
	ChevronRight,
	Copy,
	Loader2,
	MousePointer2,
	Play,
	ShieldAlert,
	Wrench,
	X,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

const UI_WORDS: Record<string, string> = {
	ui_look: "Looked at the page",
	ui_navigate: "Opened a page",
	ui_highlight: "Pointed at",
	ui_scroll_to: "Scrolled to",
	ui_click: "Pressed",
	ui_fill: "Typed into",
	ui_act: "Used a control",
};

export const toolWords = (tool: string) => {
	if (UI_WORDS[tool]) return UI_WORDS[tool];
	const words = tool.replaceAll("_", " ");
	return `${words[0]?.toUpperCase() ?? ""}${words.slice(1)}`;
};

const TARGET_KEYS = [
	"path",
	"target",
	"name",
	"appName",
	"applicationId",
	"composeId",
	"serverId",
	"projectId",
	"environmentId",
	"host",
	"repository",
];

const targetOf = (input: Record<string, unknown>) => {
	for (const key of TARGET_KEYS) {
		const value = input[key];
		if (typeof value === "string" && value) return value;
	}
	return null;
};

const Block = ({ label, children }: { label: string; children: string }) => (
	<div className="flex min-w-0 flex-col gap-1">
		<span className="text-[11px] text-muted-foreground">{label}</span>
		<pre className="max-h-48 overflow-auto rounded-md bg-muted/60 px-2.5 py-2 font-mono text-[11px] leading-4 whitespace-pre-wrap break-all text-foreground">
			{children}
		</pre>
	</div>
);

const pretty = (value: unknown) => {
	if (typeof value !== "string") return JSON.stringify(value, null, 2);
	try {
		return JSON.stringify(JSON.parse(value), null, 2);
	} catch {
		return value;
	}
};

/** One tool call: what it did, to what, how it went; opens to show input and output. */
export const ToolCard = ({ card }: { card: AssistantToolCard }) => {
	const [open, setOpen] = useState(false);
	const running = card.ok === undefined;
	const target = targetOf(card.input ?? {});
	const Icon = card.ui ? MousePointer2 : Wrench;
	return (
		<div className="t-tile-enter overflow-hidden rounded-lg border border-border/70 bg-card/40 text-xs transition-colors duration-100 hover:border-border">
			<button
				type="button"
				onClick={() => setOpen((was) => !was)}
				aria-expanded={open}
				className="flex w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2"
			>
				<span
					className={cn(
						"grid size-5 shrink-0 place-items-center rounded-md",
						card.ui
							? "bg-violet-500/10 text-violet-500"
							: "bg-sky-500/10 text-sky-500",
					)}
				>
					<Icon className="size-3" />
				</span>
				<span className="shrink-0 font-medium text-foreground">
					{toolWords(card.tool)}
				</span>
				{target && (
					<span className="min-w-0 truncate font-mono text-muted-foreground">
						{target}
					</span>
				)}
				<span className="ml-auto flex shrink-0 items-center gap-1.5 text-muted-foreground tabular-nums">
					{running ? (
						<Loader2 className="size-3 animate-spin" />
					) : card.ok ? (
						<Check className="size-3 text-emerald-500" />
					) : (
						<X className="size-3 text-destructive" />
					)}
					{card.ms !== undefined && <span>{formatMs(card.ms)}</span>}
					<ChevronRight
						className={cn(
							"size-3 transition-transform duration-150",
							open && "rotate-90",
						)}
					/>
				</span>
			</button>
			{open && (
				<div className="flex flex-col gap-2 border-t border-border/60 px-2.5 py-2">
					<Block label="Input">{pretty(card.input ?? {})}</Block>
					{card.output !== undefined && (
						<Block label="Output (secrets masked)">{pretty(card.output)}</Block>
					)}
				</div>
			)}
		</div>
	);
};

export const formatMs = (ms: number) =>
	ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;

const STATUS: Record<AssistantStoredAction["status"], string> = {
	proposed: "Waiting for you",
	needs_approval: "Needs your approval",
	done: "Ran",
	failed: "Failed",
	blocked: "Not run",
	denied: "Denied",
};

/** A change the assistant wants to make, with Approve and Deny inline. */
export const ApprovalCard = ({
	action,
	messageId,
	onSettled,
}: {
	action: AssistantStoredAction;
	messageId: string;
	onSettled: (next: Partial<AssistantStoredAction>) => void;
}) => {
	const decide = api.assistant.decide.useMutation();
	const utils = api.useUtils();
	const waiting =
		action.status === "proposed" || action.status === "needs_approval";
	const canDecide = waiting && messageId !== "draft";
	const run = async (approve: boolean) => {
		try {
			const result = await decide.mutateAsync({
				messageId,
				actionId: action.id,
				approve,
			});
			onSettled({ status: result.status });
			if (approve) toast.success(`Ran ${toolWords(action.tool).toLowerCase()}`);
		} catch (error) {
			const note = error instanceof Error ? error.message : "The step failed";
			onSettled({ status: "failed", note });
			toast.error(note);
		} finally {
			void utils.assistant.state.invalidate();
		}
	};
	return (
		<div
			className={cn(
				"t-tile-enter flex flex-col gap-2 rounded-lg border px-3 py-2.5 text-xs",
				waiting && action.destructive
					? "border-destructive/40 bg-destructive/5"
					: waiting
						? "border-amber-500/40 bg-amber-500/5"
						: "border-border/70 bg-card/40",
			)}
		>
			<div className="flex min-w-0 items-start gap-2">
				{action.destructive ? (
					<ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" />
				) : (
					<Play className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
				)}
				<span className="min-w-0 flex-1 font-mono leading-5 break-words text-foreground">
					{action.summary}
				</span>
				<span
					className={cn(
						"shrink-0 leading-5",
						action.status === "failed" || action.status === "denied"
							? "text-destructive"
							: "text-muted-foreground",
					)}
				>
					{STATUS[action.status]}
				</span>
			</div>
			{action.note && (
				<p className="text-[11px] text-muted-foreground">{action.note}</p>
			)}
			{canDecide && (
				<div className="flex gap-2">
					<Button
						size="xs"
						variant={action.destructive ? "destructive" : "default"}
						isLoading={decide.isPending && decide.variables?.approve === true}
						disabled={decide.isPending}
						onClick={() => run(true)}
					>
						<Check className="size-3" /> Approve
					</Button>
					<Button
						size="xs"
						variant="outline"
						disabled={decide.isPending}
						onClick={() => run(false)}
					>
						<X className="size-3" /> Deny
					</Button>
				</div>
			)}
		</div>
	);
};

/** A UI step that waits for the person, such as pressing Delete. */
export const UiApprovalCard = ({
	summary,
	onDecide,
}: {
	summary: string;
	onDecide: (approved: boolean) => void;
}) => (
	<div className="t-tile-enter flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-xs">
		<div className="flex items-start gap-2">
			<ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" />
			<span className="min-w-0 flex-1 leading-5 text-foreground">
				The assistant wants to {summary.charAt(0).toLowerCase()}
				{summary.slice(1)} on this page.
			</span>
		</div>
		<div className="flex gap-2">
			<Button size="xs" variant="destructive" onClick={() => onDecide(true)}>
				<Check className="size-3" /> Approve
			</Button>
			<Button size="xs" variant="outline" onClick={() => onDecide(false)}>
				<X className="size-3" /> Deny
			</Button>
		</div>
	</div>
);

export const CopyButton = ({
	text,
	label = "Copy",
	className,
}: {
	text: string;
	label?: string;
	className?: string;
}) => {
	const [copied, setCopied] = useState(false);
	return (
		<button
			type="button"
			aria-label={label}
			title={label}
			onClick={async () => {
				await navigator.clipboard.writeText(text);
				setCopied(true);
				setTimeout(() => setCopied(false), 1200);
			}}
			className={cn(
				"grid size-6 place-items-center rounded-md text-muted-foreground transition-colors duration-100 hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2",
				className,
			)}
		>
			{copied ? (
				<Check className="t-check size-3.5 text-emerald-500" />
			) : (
				<Copy className="size-3.5" />
			)}
		</button>
	);
};

export const IconAction = ({
	label,
	onClick,
	children,
	disabled,
}: {
	label: string;
	onClick: () => void;
	children: ReactNode;
	disabled?: boolean;
}) => (
	<button
		type="button"
		aria-label={label}
		title={label}
		disabled={disabled}
		onClick={onClick}
		className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors duration-100 hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 disabled:pointer-events-none disabled:opacity-40"
	>
		{children}
	</button>
);
