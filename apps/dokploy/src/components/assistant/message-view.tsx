import type { AssistantAttachment } from "@dokploy/server/db/schema";
import { FileText, Pencil, RotateCcw } from "lucide-react";
import { useState } from "react";
import { AssistantMarkdown } from "~/components/shared/assistant-markdown";
import { Button } from "~/components/ui/button";
import { plainMentions, splitMentions } from "~/lib/assistant/mentions";
import {
	ApprovalCard,
	CopyButton,
	formatMs,
	IconAction,
	ToolCard,
} from "./message-parts";
import type { ChatMessage } from "./use-assistant-chat";

const Attachments = ({ items }: { items: AssistantAttachment[] }) => (
	<div className="flex flex-wrap justify-end gap-1.5">
		{items.map((attachment, index) =>
			attachment.kind === "image" ? (
				<img
					key={`${attachment.name}-${index}`}
					src={attachment.data}
					alt={attachment.name}
					className="max-h-32 max-w-48 rounded-lg border border-border/70 object-cover"
				/>
			) : (
				<span
					key={`${attachment.name}-${index}`}
					className="flex max-w-56 items-center gap-1.5 rounded-lg border border-border/70 bg-card/40 px-2 py-1 text-xs"
				>
					<FileText className="size-3.5 shrink-0 text-muted-foreground" />
					<span className="truncate">{attachment.name}</span>
				</span>
			),
		)}
	</div>
);

const UserText = ({ text }: { text: string }) => (
	<>
		{splitMentions(text).map((piece, index) =>
			"text" in piece ? (
				<span key={index}>{piece.text}</span>
			) : (
				<span
					key={index}
					className="rounded-md bg-primary/10 px-1 py-px font-medium text-primary"
				>
					@{piece.mention.label}
				</span>
			),
		)}
	</>
);

export const Thinking = () => (
	<div className="flex flex-col gap-2 py-1" aria-label="Thinking">
		{[0.9, 0.75, 0.5].map((width) => (
			<span
				key={width}
				className="h-2.5 animate-pulse rounded-full bg-muted"
				style={{ width: `${width * 100}%` }}
			/>
		))}
	</div>
);

export const MessageView = ({
	message,
	isLastAnswer,
	busy,
	onEdit,
	onRegenerate,
	onActionSettled,
}: {
	message: ChatMessage;
	isLastAnswer: boolean;
	busy: boolean;
	onEdit: (text: string) => void;
	onRegenerate: () => void;
	onActionSettled: (actionId: string, patch: Record<string, unknown>) => void;
}) => {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(message.content);
	const { parts } = message;

	if (message.role === "user") {
		return (
			<div className="group/msg t-tile-enter flex flex-col items-end gap-1.5">
				{!!parts.attachments?.length && (
					<Attachments items={parts.attachments} />
				)}
				{editing ? (
					<div className="flex w-full flex-col gap-2 rounded-xl border border-ring bg-background p-2">
						<textarea
							value={draft}
							ref={(element) => element?.focus()}
							aria-label="Edit message"
							onChange={(event) => setDraft(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Escape") setEditing(false);
								if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
									setEditing(false);
									onEdit(draft);
								}
							}}
							className="field-sizing-content max-h-48 min-h-16 w-full resize-none bg-transparent px-1 text-sm outline-none"
						/>
						<p className="px-1 text-[11px] text-muted-foreground">
							Sending this drops the replies after it.
						</p>
						<div className="flex justify-end gap-2">
							<Button
								size="xs"
								variant="outline"
								onClick={() => setEditing(false)}
							>
								Cancel
							</Button>
							<Button
								size="xs"
								disabled={!draft.trim() || busy}
								onClick={() => {
									setEditing(false);
									onEdit(draft);
								}}
							>
								Send
							</Button>
						</div>
					</div>
				) : (
					message.content && (
						<div className="max-w-[88%] rounded-2xl rounded-br-md bg-muted px-3 py-2 text-sm whitespace-pre-wrap break-words text-foreground">
							<UserText text={message.content} />
						</div>
					)
				)}
				{!editing && (
					<div className="flex gap-0.5 opacity-0 transition-opacity duration-100 group-focus-within/msg:opacity-100 group-hover/msg:opacity-100">
						<CopyButton
							text={plainMentions(message.content)}
							label="Copy message"
						/>
						<IconAction
							label="Edit and resend"
							disabled={busy || message.id.startsWith("draft")}
							onClick={() => {
								setDraft(message.content);
								setEditing(true);
							}}
						>
							<Pencil className="size-3.5" />
						</IconAction>
					</div>
				)}
			</div>
		);
	}

	const meta = [
		parts.model,
		parts.usage?.totalTokens
			? `${parts.usage.totalTokens.toLocaleString()} tokens`
			: null,
		parts.durationMs !== undefined ? formatMs(parts.durationMs) : null,
	].filter(Boolean);
	const empty =
		!message.content && !parts.tools?.length && !parts.actions?.length;

	return (
		<div className="group/msg t-tile-enter flex flex-col gap-2">
			{!!parts.tools?.length && (
				<div className="flex flex-col gap-1.5">
					{parts.tools.map((card) => (
						<ToolCard key={card.id} card={card} />
					))}
				</div>
			)}
			{message.content ? (
				<AssistantMarkdown>{message.content}</AssistantMarkdown>
			) : (
				message.streaming && empty && <Thinking />
			)}
			{parts.actions?.map((action) => (
				<ApprovalCard
					key={action.id}
					action={action}
					messageId={message.id}
					onSettled={(patch) => onActionSettled(action.id, patch)}
				/>
			))}
			{parts.error && (
				<p className="rounded-lg bg-destructive/10 px-3 py-2 text-[13px] text-destructive">
					{parts.error}
				</p>
			)}
			{parts.stopped && (
				<p className="text-[11px] text-muted-foreground">Stopped.</p>
			)}
			{!message.streaming && (
				<div className="flex items-center gap-0.5 text-[11px] text-muted-foreground">
					{message.content && (
						<CopyButton text={message.content} label="Copy answer" />
					)}
					{isLastAnswer && (
						<IconAction
							label="Answer again"
							disabled={busy}
							onClick={onRegenerate}
						>
							<RotateCcw className="size-3.5" />
						</IconAction>
					)}
					{meta.length > 0 && (
						<span className="ml-1 truncate tabular-nums opacity-0 transition-opacity duration-100 group-hover/msg:opacity-100">
							{meta.join(" · ")}
						</span>
					)}
				</div>
			)}
		</div>
	);
};
