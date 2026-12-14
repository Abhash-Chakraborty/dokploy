import { useVirtualizer } from "@tanstack/react-virtual";
import { FancyAnsi } from "fancy-ansi";
import escapeRegExp from "lodash/escapeRegExp";
import {
	ChevronDown,
	ChevronRight,
	ChevronUp,
	CircleX,
	Download,
	FileText,
	Link2,
	Search,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "~/components/shared/layout";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";

const fancyAnsi = new FancyAnsi();
// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes start with ESC
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const plain = (text: string) => text.replace(ANSI, "");

export type LogLine = { n: number; text: string };

type Row =
	| { kind: "line"; line: LogLine; depth: number }
	| {
			kind: "group";
			line: LogLine;
			title: string;
			size: number;
			open: boolean;
	  };

type Group = { start: number; end: number };

/** `##[group]` lines open a section that `##[endgroup]` closes. */
const findGroups = (lines: LogLine[]) => {
	const groups = new Map<number, Group>();
	let open: number | null = null;
	lines.forEach((line, index) => {
		const text = plain(line.text);
		if (text.startsWith("##[group]")) {
			if (open !== null) groups.set(open, { start: open, end: index - 1 });
			open = index;
		} else if (text.startsWith("##[endgroup]") && open !== null) {
			groups.set(open, { start: open, end: index });
			open = null;
		}
	});
	if (open !== null) groups.set(open, { start: open, end: lines.length - 1 });
	return groups;
};

const highlight = (html: string, term: string) => {
	if (!term) return html;
	const pattern = new RegExp(`(${escapeRegExp(term)})`, "gi");
	return html
		.split(/(<[^>]+>)/)
		.map((part) =>
			part.startsWith("<")
				? part
				: part.replace(
						pattern,
						'<mark class="rounded-sm bg-orange-200/80 text-foreground dark:bg-orange-900/80">$1</mark>',
					),
		)
		.join("");
};

// Lines that read like an error, in the build's own words.
const ERROR_TEXT =
	/\berror\b|\bERR!|\bFAIL(?:ED)?\b|\(fail\)|✖|✗|\bpanic:|\bfatal:|ECONNREFUSED|Traceback \(most recent|\bP\d{4}:/i;
const NOT_ERROR = /\b0 (?:errors?|failed|fail)\b|^\s*(?:\(pass\)|✓)/i;

export const isErrorLine = (text: string) =>
	text.startsWith("##[error]") ||
	(ERROR_TEXT.test(text) && !NOT_ERROR.test(text));

const lineTone = (text: string) => {
	if (text.startsWith("##[error]"))
		return "bg-status-failed/10 text-status-failed";
	if (isErrorLine(text)) return "bg-status-failed/5 text-status-failed";
	if (text.startsWith("##[warning]")) return "bg-status-restarting/10";
	if (text.startsWith("##[command]")) return "text-sky-600 dark:text-sky-400";
	return "";
};

const displayText = (text: string) =>
	text.replace(/^##\[(?:error|warning|notice|debug|command)\]/, "");

export const CiLogViewer = ({
	lines,
	isLoading,
	state,
	error,
	truncated,
	fileName,
	focusLine,
	compact = false,
	follow = false,
}: {
	lines: LogLine[] | undefined;
	isLoading: boolean;
	state?: string;
	error?: string | null;
	truncated?: boolean;
	fileName: string;
	focusLine?: number | null;
	/** Inside a step: shorter, with the toolbar only for long output. */
	compact?: boolean;
	/** Keep the newest line in view, for a live log. */
	follow?: boolean;
}) => {
	const all = lines ?? [];
	const groups = useMemo(() => findGroups(all), [all]);
	const [opened, setOpened] = useState<Set<number>>(new Set());
	const [term, setTerm] = useState("");
	const [hit, setHit] = useState(0);
	const [selected, setSelected] = useState<number | null>(null);
	const scrollRef = useRef<HTMLDivElement>(null);

	const matches = useMemo(() => {
		if (term.length < 2) return [] as number[];
		const needle = term.toLowerCase();
		return all
			.map((l, i) => (plain(l.text).toLowerCase().includes(needle) ? i : -1))
			.filter((i) => i >= 0);
	}, [all, term]);

	const groupOf = useMemo(() => {
		const owner = new Map<number, number>();
		for (const g of groups.values())
			for (let i = g.start + 1; i <= g.end; i++) owner.set(i, g.start);
		return owner;
	}, [groups]);

	// Open the sections worth reading first: any with an error, else the last.
	useEffect(() => {
		const withError = [...groups.values()]
			.filter((g) =>
				all
					.slice(g.start, g.end + 1)
					.some((l) => l.text.startsWith("##[error]")),
			)
			.map((g) => g.start);
		const last = [...groups.keys()].at(-1);
		setOpened(
			new Set(
				withError.length > 0 ? withError : last !== undefined ? [last] : [],
			),
		);
	}, [groups, all]);

	const rows = useMemo(() => {
		const out: Row[] = [];
		for (let i = 0; i < all.length; i++) {
			const line = all[i] as LogLine;
			const group = groups.get(i);
			if (group) {
				const open = opened.has(i);
				out.push({
					kind: "group",
					line,
					title: plain(line.text).replace("##[group]", ""),
					size: group.end - group.start,
					open,
				});
				if (!open) i = group.end;
				continue;
			}
			if (plain(line.text).startsWith("##[endgroup]")) continue;
			out.push({ kind: "line", line, depth: groupOf.has(i) ? 1 : 0 });
		}
		return out;
	}, [all, groups, opened, groupOf]);

	const virtualizer = useVirtualizer({
		count: rows.length,
		getScrollElement: () => scrollRef.current,
		estimateSize: () => 20,
		overscan: 30,
	});

	const reveal = (index: number) => {
		const owner = groupOf.get(index);
		if (owner !== undefined && !opened.has(owner)) {
			setOpened((prev) => new Set(prev).add(owner));
		}
		setSelected(all[index]?.n ?? null);
	};

	useEffect(() => {
		if (selected === null) return;
		const at = rows.findIndex((r) => r.line.n === selected);
		if (at >= 0) virtualizer.scrollToIndex(at, { align: "center" });
	}, [selected, rows, virtualizer]);

	useEffect(() => {
		if (!focusLine || all.length === 0) return;
		const index = all.findIndex((l) => l.n === focusLine);
		if (index >= 0) reveal(index);
	}, [focusLine, all.length]);

	const go = (step: number) => {
		if (matches.length === 0) return;
		const next = (hit + step + matches.length) % matches.length;
		setHit(next);
		reveal(matches[next] as number);
	};

	const firstError = (() => {
		const marked = all.findIndex((l) => plain(l.text).startsWith("##[error]"));
		const said = all.findIndex((l) => isErrorLine(plain(l.text)));
		return said >= 0 && (marked < 0 || said < marked) ? said : marked;
	})();

	useEffect(() => {
		if (follow && rows.length > 0)
			virtualizer.scrollToIndex(rows.length - 1, { align: "end" });
	}, [follow, rows.length, virtualizer]);

	const copyLink = (n: number) => {
		const url = new URL(window.location.href);
		url.hash = `L${n}`;
		void navigator.clipboard.writeText(url.toString());
		window.history.replaceState(null, "", url.toString());
		setSelected(n);
		toast.success("Link to line copied");
	};

	const download = () => {
		const blob = new Blob([all.map((l) => plain(l.text)).join("\n")], {
			type: "text/plain",
		});
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = fileName;
		a.click();
		URL.revokeObjectURL(url);
	};

	if (isLoading)
		return (
			<div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/20 p-4">
				{Array.from({ length: 12 }, (_, i) => (
					<Skeleton
						key={i}
						className="h-3"
						style={{ width: `${40 + ((i * 37) % 55)}%` }}
					/>
				))}
			</div>
		);

	if (all.length === 0)
		return (
			<EmptyState
				icon={FileText}
				title={
					state === "empty"
						? "This step printed nothing"
						: state === "pending"
							? "The log arrives when the job ends"
							: state === "expired"
								? "This log was deleted"
								: state === "failed"
									? "Couldn't copy the log from GitHub"
									: "No log for this job"
				}
				description={
					state === "empty"
						? "GitHub's log has no lines for it."
						: state === "pending" || state === "none"
							? "GitHub only serves a job's log once it has finished. Dokploy copies it, masks secrets, and keeps it here."
							: state === "expired"
								? "Logs are kept for the number of days set in the Runners tab. Steps and the failure card stay."
								: (error ?? "GitHub didn't return a log for this job.")
				}
			/>
		);

	return (
		<div className="flex flex-col gap-2">
			<div
				className={cn(
					"flex flex-wrap items-center gap-2",
					compact && all.length < 40 && "hidden",
				)}
			>
				<div className="relative w-full sm:w-64">
					<Input
						value={term}
						onChange={(e) => {
							setTerm(e.target.value);
							setHit(0);
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								go(e.shiftKey ? -1 : 1);
							}
						}}
						placeholder="Search the log"
						className="pl-8"
						aria-label="Search the log"
					/>
					<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
				</div>
				{term.length >= 2 && (
					<span className="text-[13px] text-muted-foreground tabular-nums">
						{matches.length === 0
							? "No matches"
							: `${hit + 1} of ${matches.length}`}
					</span>
				)}
				<Button
					variant="ghost"
					size="icon"
					aria-label="Previous match"
					disabled={matches.length === 0}
					onClick={() => go(-1)}
				>
					<ChevronUp className="size-4" />
				</Button>
				<Button
					variant="ghost"
					size="icon"
					aria-label="Next match"
					disabled={matches.length === 0}
					onClick={() => go(1)}
				>
					<ChevronDown className="size-4" />
				</Button>
				<div className="ml-auto flex items-center gap-2">
					{firstError >= 0 && (
						<Button
							variant="outline"
							size="sm"
							onClick={() => reveal(firstError)}
						>
							<CircleX className="size-4 text-status-failed" />
							First error
						</Button>
					)}
					<Button variant="outline" size="sm" onClick={download}>
						<Download className="size-4" />
						Download
					</Button>
				</div>
			</div>
			{truncated && (
				<p className="text-[13px] text-muted-foreground">
					Showing the last {all.length.toLocaleString()} lines. Download keeps
					the same lines.
				</p>
			)}
			<div
				ref={scrollRef}
				className={cn(
					"min-h-12 overflow-auto rounded-lg border border-border/60 bg-muted/20 font-mono text-xs leading-5",
					compact
						? "max-h-[min(55vh,480px)]"
						: "max-h-[min(70vh,720px)] min-h-24",
				)}
				style={{ height: virtualizer.getTotalSize() + 2 }}
			>
				<div
					className="relative w-full"
					style={{ height: virtualizer.getTotalSize() }}
				>
					{virtualizer.getVirtualItems().map((item) => {
						const row = rows[item.index] as Row;
						const n = row.line.n;
						const raw = plain(row.line.text);
						const active = selected === n;
						return (
							<div
								key={item.key}
								data-index={item.index}
								ref={virtualizer.measureElement}
								className={cn(
									"group/line absolute left-0 flex w-full min-w-max items-start",
									row.kind === "line" && lineTone(raw),
									active && "bg-primary/10",
								)}
								style={{ transform: `translateY(${item.start}px)` }}
							>
								<button
									type="button"
									onClick={() => copyLink(n)}
									title="Copy a link to this line"
									className="sticky left-0 flex w-16 shrink-0 items-center justify-end gap-1 bg-inherit pr-3 text-right text-muted-foreground/70 tabular-nums select-none hover:text-foreground"
								>
									<Link2 className="size-3 opacity-0 group-hover/line:opacity-100" />
									{n}
								</button>
								{row.kind === "group" ? (
									<button
										type="button"
										onClick={() =>
											setOpened((prev) => {
												const next = new Set(prev);
												const index = all.findIndex((l) => l.n === n);
												if (next.has(index)) next.delete(index);
												else next.add(index);
												return next;
											})
										}
										className="flex items-center gap-1 pr-4 text-left font-medium hover:text-foreground"
									>
										{row.open ? (
											<ChevronDown className="size-3.5" />
										) : (
											<ChevronRight className="size-3.5" />
										)}
										<span
											dangerouslySetInnerHTML={{
												__html: highlight(fancyAnsi.toHtml(row.title), term),
											}}
										/>
										{!row.open && (
											<span className="ml-2 font-normal text-muted-foreground">
												{row.size} {row.size === 1 ? "line" : "lines"}
											</span>
										)}
									</button>
								) : (
									<span
										className={cn(
											"pr-4 whitespace-pre",
											row.depth > 0 && "pl-5",
										)}
										dangerouslySetInnerHTML={{
											__html: highlight(
												fancyAnsi.toHtml(displayText(row.line.text)),
												term,
											),
										}}
									/>
								)}
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
};
