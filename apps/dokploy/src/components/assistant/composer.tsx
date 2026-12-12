import type { AssistantAttachment } from "@dokploy/server/db/schema";
import {
	ArrowUp,
	Box,
	FileText,
	FolderKanban,
	ImageIcon,
	Paperclip,
	Server,
	Slash,
	Square,
	X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import {
	MAX_MENTIONS,
	type Mention,
	mentionToken,
} from "~/lib/assistant/mentions";
import { SLASH_COMMANDS } from "~/lib/assistant/slash";
import { extractServices } from "~/lib/services";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

const MAX_IMAGE_BYTES = 1_400_000;
const LONG_PASTE = 1200;

type Suggestion =
	| { kind: "slash"; name: string; hint: string }
	| { kind: "mention"; mention: Mention; hint: string };

const MENTION_ICON = {
	project: FolderKanban,
	server: Server,
} as const;

const useMentionOptions = (enabled: boolean) => {
	const { data: projects } = api.project.all.useQuery(undefined, { enabled });
	const { data: servers } = api.server.all.useQuery(undefined, {
		enabled,
		retry: false,
	});
	return useMemo(() => {
		const options: { mention: Mention; hint: string }[] = [];
		for (const project of projects ?? []) {
			options.push({
				mention: {
					kind: "project",
					id: project.projectId,
					label: project.name,
				},
				hint: "Project",
			});
			for (const environment of project.environments ?? []) {
				for (const service of extractServices(environment as never)) {
					options.push({
						mention: {
							kind: service.type,
							id: service.id,
							label: service.name,
						},
						hint: `${project.name} / ${environment.name}`,
					});
				}
			}
		}
		for (const server of servers ?? []) {
			options.push({
				mention: { kind: "server", id: server.serverId, label: server.name },
				hint: server.ipAddress ? `Server · ${server.ipAddress}` : "Server",
			});
		}
		return options;
	}, [projects, servers]);
};

const readFile = (file: File, as: "text" | "data") =>
	new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result ?? ""));
		reader.onerror = () => reject(reader.error);
		if (as === "text") reader.readAsText(file);
		else reader.readAsDataURL(file);
	});

export const Composer = ({
	disabled,
	streaming,
	vision,
	onSend,
	onStop,
	onSlashNew,
	footer,
	initialText,
}: {
	disabled: boolean;
	streaming: boolean;
	vision: boolean;
	onSend: (text: string, attachments: AssistantAttachment[]) => void;
	onStop: () => void;
	onSlashNew: () => void;
	footer?: React.ReactNode;
	initialText?: string;
}) => {
	const [text, setText] = useState(initialText ?? "");
	const [attachments, setAttachments] = useState<AssistantAttachment[]>([]);
	const [picked, setPicked] = useState<Mention[]>([]);
	const [trigger, setTrigger] = useState<{
		kind: "slash" | "mention";
		query: string;
		start: number;
	} | null>(null);
	const [active, setActive] = useState(0);
	const area = useRef<HTMLTextAreaElement>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	const options = useMentionOptions(trigger?.kind === "mention");

	const suggestions: Suggestion[] = useMemo(() => {
		if (!trigger) return [];
		const query = trigger.query.toLowerCase();
		if (trigger.kind === "slash") {
			return SLASH_COMMANDS.filter((command) =>
				command.name.startsWith(query),
			).map((command) => ({
				kind: "slash",
				name: command.name,
				hint: command.hint,
			}));
		}
		return options
			.filter((option) => option.mention.label.toLowerCase().includes(query))
			.slice(0, 8)
			.map((option) => ({ kind: "mention", ...option }));
	}, [trigger, options]);

	const detect = (value: string, caret: number) => {
		const before = value.slice(0, caret);
		const slash = /^\/([a-z-]*)$/.exec(before);
		if (slash) {
			setTrigger({ kind: "slash", query: slash[1] ?? "", start: 0 });
			setActive(0);
			return;
		}
		const at = /(^|\s)@([^\s@]{0,40})$/.exec(before);
		if (at) {
			setTrigger({
				kind: "mention",
				query: at[2] ?? "",
				start: caret - (at[2]?.length ?? 0) - 1,
			});
			setActive(0);
			return;
		}
		setTrigger(null);
	};

	const pick = (suggestion: Suggestion) => {
		if (!trigger) return;
		const caret = area.current?.selectionStart ?? text.length;
		if (suggestion.kind === "slash") {
			if (suggestion.name === "new") {
				setText("");
				setTrigger(null);
				onSlashNew();
				return;
			}
			setText(`/${suggestion.name} `);
		} else {
			const insert = `@${suggestion.mention.label} `;
			setText(text.slice(0, trigger.start) + insert + text.slice(caret));
			setPicked((list) =>
				list.some((entry) => entry.id === suggestion.mention.id)
					? list
					: [...list, suggestion.mention].slice(-MAX_MENTIONS),
			);
		}
		setTrigger(null);
		requestAnimationFrame(() => area.current?.focus());
	};

	const addFiles = async (files: File[]) => {
		for (const file of files.slice(0, 4 - attachments.length)) {
			if (file.type.startsWith("image/")) {
				if (!vision) {
					setAttachments((list) => [
						...list,
						{
							kind: "text",
							name: file.name,
							data: `(An image named ${file.name}; this model can't see images.)`,
						},
					]);
					toast.message(
						"This model can't see images, so it gets a note instead",
					);
					continue;
				}
				if (file.size > MAX_IMAGE_BYTES) {
					toast.error(`${file.name} is over 1.4 MB`);
					continue;
				}
				const data = await readFile(file, "data");
				setAttachments((list) => [
					...list,
					{ kind: "image", name: file.name || "Screenshot", data },
				]);
				continue;
			}
			const data = await readFile(file, "text");
			setAttachments((list) => [
				...list,
				{ kind: "text", name: file.name, data: data.slice(0, 100_000) },
			]);
		}
	};

	const submit = () => {
		const value = text.trim();
		if ((!value && attachments.length === 0) || disabled || streaming) return;
		let message = value;
		for (const mention of picked) {
			message = message.replace(`@${mention.label}`, mentionToken(mention));
		}
		onSend(message, attachments);
		setText("");
		setAttachments([]);
		setPicked([]);
		setTrigger(null);
	};

	return (
		<div className="relative flex flex-col gap-2 px-3 pt-2 pb-3">
			{trigger && suggestions.length > 0 && (
				<div
					role="listbox"
					aria-label={trigger.kind === "slash" ? "Commands" : "Mentions"}
					className="absolute right-3 bottom-full left-3 z-10 mb-1 max-h-64 overflow-y-auto rounded-xl border border-border bg-popover p-1 shadow-lg animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-1 duration-150"
				>
					{suggestions.map((suggestion, index) => {
						const Icon =
							suggestion.kind === "slash"
								? Slash
								: (MENTION_ICON[
										suggestion.mention.kind as keyof typeof MENTION_ICON
									] ?? Box);
						return (
							<button
								type="button"
								role="option"
								aria-selected={index === active}
								key={
									suggestion.kind === "slash"
										? suggestion.name
										: `${suggestion.mention.kind}:${suggestion.mention.id}`
								}
								onMouseDown={(event) => {
									event.preventDefault();
									pick(suggestion);
								}}
								onMouseEnter={() => setActive(index)}
								className={cn(
									"flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm",
									index === active ? "bg-muted" : "",
								)}
							>
								<Icon className="size-3.5 shrink-0 text-muted-foreground" />
								<span className="truncate">
									{suggestion.kind === "slash"
										? `/${suggestion.name}`
										: suggestion.mention.label}
								</span>
								<span className="ml-auto truncate text-xs text-muted-foreground">
									{suggestion.hint}
								</span>
							</button>
						);
					})}
				</div>
			)}
			<div className="rounded-xl border border-border bg-background shadow-xs transition-colors duration-100 focus-within:border-ring">
				{attachments.length > 0 && (
					<div className="flex flex-wrap gap-1.5 px-2.5 pt-2.5">
						{attachments.map((attachment, index) => (
							<span
								key={`${attachment.name}-${index}`}
								className="t-tile-enter flex max-w-48 items-center gap-1.5 rounded-lg border border-border/70 bg-muted/50 py-1 pr-1 pl-2 text-xs"
							>
								{attachment.kind === "image" ? (
									<img
										src={attachment.data}
										alt=""
										className="size-5 rounded object-cover"
									/>
								) : (
									<FileText className="size-3.5 shrink-0 text-muted-foreground" />
								)}
								<span className="truncate">{attachment.name}</span>
								<button
									type="button"
									aria-label={`Remove ${attachment.name}`}
									onClick={() =>
										setAttachments((list) => list.filter((_, i) => i !== index))
									}
									className="grid size-4 place-items-center rounded text-muted-foreground hover:text-foreground"
								>
									<X className="size-3" />
								</button>
							</span>
						))}
					</div>
				)}
				<textarea
					ref={area}
					value={text}
					rows={1}
					disabled={disabled}
					aria-label="Message the assistant"
					placeholder={
						disabled
							? "The assistant is off for you"
							: "Ask, or type / for commands and @ to mention"
					}
					className="field-sizing-content block max-h-48 min-h-11 w-full resize-none bg-transparent px-3 py-2.5 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
					onChange={(event) => {
						setText(event.target.value);
						detect(event.target.value, event.target.selectionStart);
					}}
					onPaste={(event) => {
						const files = [...event.clipboardData.files];
						if (files.length) {
							event.preventDefault();
							void addFiles(files);
							return;
						}
						const pasted = event.clipboardData.getData("text");
						if (pasted.length > LONG_PASTE) {
							event.preventDefault();
							setAttachments((list) => [
								...list,
								{
									kind: "text",
									name: `Pasted text, ${pasted.split("\n").length} lines`,
									data: pasted.slice(0, 100_000),
								},
							]);
						}
					}}
					onKeyDown={(event) => {
						if (trigger && suggestions.length > 0) {
							if (event.key === "ArrowDown" || event.key === "ArrowUp") {
								event.preventDefault();
								const step = event.key === "ArrowDown" ? 1 : -1;
								setActive(
									(index) =>
										(index + step + suggestions.length) % suggestions.length,
								);
								return;
							}
							if (event.key === "Enter" || event.key === "Tab") {
								event.preventDefault();
								const choice = suggestions[active];
								if (choice) pick(choice);
								return;
							}
							if (event.key === "Escape") {
								event.preventDefault();
								setTrigger(null);
								return;
							}
						}
						if (
							event.key === "Enter" &&
							!event.shiftKey &&
							!event.nativeEvent.isComposing
						) {
							event.preventDefault();
							submit();
						}
					}}
				/>
				<div className="flex items-center gap-1 px-1.5 pb-1.5">
					<input
						ref={fileInput}
						type="file"
						multiple
						hidden
						accept={
							vision
								? "image/png,image/jpeg,image/gif,image/webp,text/*,.log,.txt,.json,.yml,.yaml,.env.example"
								: "text/*,.log,.txt,.json,.yml,.yaml"
						}
						onChange={(event) => {
							void addFiles([...(event.target.files ?? [])]);
							event.target.value = "";
						}}
					/>
					<button
						type="button"
						aria-label={vision ? "Attach a file or image" : "Attach a file"}
						title={vision ? "Attach a file or image" : "Attach a file"}
						disabled={disabled || attachments.length >= 4}
						onClick={() => fileInput.current?.click()}
						className="grid size-7 place-items-center rounded-lg text-muted-foreground transition-colors duration-100 hover:bg-muted hover:text-foreground disabled:opacity-40"
					>
						{vision ? (
							<ImageIcon className="size-4" />
						) : (
							<Paperclip className="size-4" />
						)}
					</button>
					<div className="flex min-w-0 flex-1 items-center gap-1">{footer}</div>
					{streaming ? (
						<Button
							size="icon"
							variant="secondary"
							className="size-7 rounded-lg"
							aria-label="Stop"
							onClick={onStop}
						>
							<Square className="size-3 fill-current" />
						</Button>
					) : (
						<Button
							size="icon"
							className="size-7 rounded-lg"
							aria-label="Send"
							disabled={disabled || (!text.trim() && attachments.length === 0)}
							onClick={submit}
						>
							<ArrowUp className="size-4" />
						</Button>
					)}
				</div>
			</div>
		</div>
	);
};
