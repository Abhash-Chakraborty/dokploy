import { formatDistanceToNow } from "date-fns";
import { Check, MessageSquare, Pencil, Search, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { api } from "~/utils/api";

const Highlight = ({ text, query }: { text: string; query: string }) => {
	const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
	if (at === -1) return <>{text}</>;
	return (
		<>
			{text.slice(0, at)}
			<mark className="rounded-sm bg-amber-400/30 text-foreground">
				{text.slice(at, at + query.length)}
			</mark>
			{text.slice(at + query.length)}
		</>
	);
};

/** Past chats: search, open, rename in place, delete with undo. */
export const ThreadList = ({
	activeId,
	onOpen,
	onDeleted,
}: {
	activeId: string | null;
	onOpen: (id: string) => void;
	onDeleted: (id: string) => void;
}) => {
	const utils = api.useUtils();
	const [query, setQuery] = useState("");
	const [debounced, setDebounced] = useState("");
	const [editing, setEditing] = useState<string | null>(null);
	const [title, setTitle] = useState("");
	const [hidden, setHidden] = useState<string[]>([]);
	const [active, setActive] = useState(0);
	const listRef = useRef<HTMLUListElement>(null);
	useEffect(() => {
		const timer = setTimeout(() => setDebounced(query), 200);
		return () => clearTimeout(timer);
	}, [query]);
	const { data, isLoading } = api.assistant.threads.list.useQuery(
		debounced ? { search: debounced } : undefined,
	);
	const rename = api.assistant.threads.rename.useMutation();
	const remove = api.assistant.threads.remove.useMutation();
	const threads = (data ?? []).filter((thread) => !hidden.includes(thread.id));

	const saveTitle = async (id: string) => {
		setEditing(null);
		if (!title.trim()) return;
		await rename.mutateAsync({ id, title }).catch((error: Error) => {
			toast.error(error.message);
		});
		await utils.assistant.threads.list.invalidate();
	};

	const deleteWithUndo = (id: string, name: string) => {
		setHidden((list) => [...list, id]);
		let undone = false;
		toast(`Deleted "${name}"`, {
			action: {
				label: "Undo",
				onClick: () => {
					undone = true;
					setHidden((list) => list.filter((entry) => entry !== id));
				},
			},
			duration: 5000,
			onAutoClose: async () => {
				if (undone) return;
				await remove.mutateAsync({ id }).catch(() => undefined);
				onDeleted(id);
				await utils.assistant.threads.list.invalidate();
			},
			onDismiss: async () => {
				if (undone) return;
				await remove.mutateAsync({ id }).catch(() => undefined);
				onDeleted(id);
				await utils.assistant.threads.list.invalidate();
			},
		});
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-3">
			<div className="relative">
				<Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
				<Input
					value={query}
					autoFocus
					onChange={(event) => setQuery(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "ArrowDown") {
							event.preventDefault();
							setActive((index) => Math.min(index + 1, threads.length - 1));
						} else if (event.key === "ArrowUp") {
							event.preventDefault();
							setActive((index) => Math.max(index - 1, 0));
						} else if (event.key === "Enter" && threads[active]) {
							onOpen(threads[active].id);
						}
					}}
					placeholder="Search chats"
					aria-label="Search chats"
					className="h-8 pl-8"
				/>
			</div>
			{isLoading && (
				<ul className="flex flex-col gap-1.5" aria-hidden>
					{[0.8, 0.6, 0.7, 0.5, 0.65].map((width) => (
						<li
							key={width}
							className="flex flex-col gap-1.5 rounded-lg px-2.5 py-2"
						>
							<span
								className="h-2.5 animate-pulse rounded-full bg-muted"
								style={{ width: `${width * 100}%` }}
							/>
							<span className="h-2 w-16 animate-pulse rounded-full bg-muted/70" />
						</li>
					))}
				</ul>
			)}
			{!isLoading && threads.length === 0 && (
				<div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-8 text-center">
					<span className="grid size-9 place-items-center rounded-lg bg-muted text-muted-foreground">
						<MessageSquare className="size-4" />
					</span>
					<p className="text-sm font-medium">
						{debounced ? `No chats match "${debounced}"` : "No chats yet"}
					</p>
					<p className="text-[13px] text-muted-foreground">
						{debounced
							? "Search looks at titles and messages."
							: "Your conversations show up here and stay after a reload."}
					</p>
				</div>
			)}
			<ul
				ref={listRef}
				className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto"
			>
				{threads.map((thread, index) => (
					<li
						key={thread.id}
						className={cn(
							"group/thread t-tile-enter flex min-h-11 items-center gap-1 rounded-lg pr-1 transition-colors duration-100 hover:bg-muted/60",
							(thread.id === activeId || index === active) && "bg-muted/60",
						)}
					>
						{editing === thread.id ? (
							<form
								className="flex flex-1 items-center gap-1 px-1.5"
								onSubmit={(event) => {
									event.preventDefault();
									void saveTitle(thread.id);
								}}
							>
								<Input
									value={title}
									autoFocus
									aria-label="Chat name"
									onChange={(event) => setTitle(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Escape") setEditing(null);
									}}
									className="h-7 text-sm"
								/>
								<button
									type="submit"
									aria-label="Save name"
									className="grid size-6 place-items-center rounded-md text-muted-foreground hover:text-foreground"
								>
									<Check className="size-3.5" />
								</button>
								<button
									type="button"
									aria-label="Cancel"
									onClick={() => setEditing(null)}
									className="grid size-6 place-items-center rounded-md text-muted-foreground hover:text-foreground"
								>
									<X className="size-3.5" />
								</button>
							</form>
						) : (
							<>
								<button
									type="button"
									onClick={() => onOpen(thread.id)}
									className="flex min-w-0 flex-1 flex-col items-start gap-0.5 px-2.5 py-1.5 text-left focus-visible:outline-2"
								>
									<span className="w-full truncate text-sm">
										<Highlight text={thread.title} query={debounced} />
									</span>
									<span className="text-[11px] text-muted-foreground">
										{formatDistanceToNow(new Date(thread.updatedAt), {
											addSuffix: true,
										})}
									</span>
								</button>
								<span className="flex opacity-0 transition-opacity duration-100 group-focus-within/thread:opacity-100 group-hover/thread:opacity-100">
									<button
										type="button"
										aria-label={`Rename ${thread.title}`}
										onClick={() => {
											setTitle(thread.title);
											setEditing(thread.id);
										}}
										className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground"
									>
										<Pencil className="size-3.5" />
									</button>
									<button
										type="button"
										aria-label={`Delete ${thread.title}`}
										onClick={() => deleteWithUndo(thread.id, thread.title)}
										className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-background hover:text-destructive"
									>
										<Trash2 className="size-3.5" />
									</button>
								</span>
							</>
						)}
					</li>
				))}
			</ul>
		</div>
	);
};
