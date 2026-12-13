import { X } from "lucide-react";
import {
	type ComponentProps,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "~/lib/utils";

export function useSelection(ids: readonly string[]) {
	const [picked, setPicked] = useState<string[]>([]);

	// Rows that leave the list (filtered out, deleted) must not stay selected behind the user's back.
	const idKey = ids.join("\u0000");
	useEffect(() => {
		const present = new Set(ids);
		setPicked((current) => {
			const next = current.filter((id) => present.has(id));
			return next.length === current.length ? current : next;
		});
	}, [idKey]);

	const set = useMemo(() => new Set(picked), [picked]);
	const isSelected = useCallback((id: string) => set.has(id), [set]);
	const toggle = useCallback((id: string, on?: boolean) => {
		setPicked((current) => {
			const has = current.includes(id);
			const want = on ?? !has;
			if (want === has) return current;
			return want ? [...current, id] : current.filter((x) => x !== id);
		});
	}, []);
	const selectAll = useCallback(() => setPicked([...ids]), [idKey]);
	const clear = useCallback(() => setPicked([]), []);

	const count = picked.length;
	return {
		selected: picked,
		setSelected: setPicked,
		isSelected,
		toggle,
		selectAll,
		clear,
		count,
		total: ids.length,
		allSelected: ids.length > 0 && count === ids.length,
		someSelected: count > 0 && count < ids.length,
	};
}

export type Selection = ReturnType<typeof useSelection>;

/** Header checkbox state for a table that uses useSelection. */
export function headerCheckState(
	selection: Selection,
): boolean | "indeterminate" {
	if (selection.allSelected) return true;
	if (selection.someSelected) return "indeterminate";
	return false;
}

function useMainBox() {
	const [box, setBox] = useState<{ left: number; width: number } | null>(null);
	useLayoutEffect(() => {
		const main = document.querySelector("main");
		if (!main) return;
		const measure = () => {
			const r = main.getBoundingClientRect();
			setBox({ left: r.left, width: r.width });
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(main);
		window.addEventListener("resize", measure);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", measure);
		};
	}, []);
	return box;
}

const BAR_BUTTON =
	"inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-medium whitespace-nowrap transition-colors duration-100 hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0";

const OPEN_DIALOG =
	"[role=dialog][data-state=open],[role=alertdialog][data-state=open]";

export function SelectionBar({
	selection,
	noun = "item",
	children,
	busy,
}: {
	selection: Pick<
		Selection,
		"count" | "total" | "allSelected" | "selectAll" | "clear"
	>;
	/** Singular name of what is selected, e.g. "service". */
	noun?: string;
	children?: ReactNode;
	busy?: boolean;
}) {
	const { count, total, allSelected, selectAll, clear } = selection;
	const open = count > 0;
	const [mounted, setMounted] = useState(open);
	const box = useMainBox();

	useEffect(() => {
		if (open) {
			setMounted(true);
			return;
		}
		// A dialog opened from the bar (Duplicate, Run command) lives in the
		// bar's tree; if a refresh empties the selection, keep it mounted until
		// that dialog closes so its form isn't thrown away.
		const t = window.setInterval(() => {
			if (!document.querySelector(OPEN_DIALOG)) setMounted(false);
		}, 220);
		return () => window.clearInterval(t);
	}, [open]);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			if (
				document.querySelector("[role=dialog],[role=alertdialog],[role=menu]")
			)
				return;
			clear();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, clear]);

	if (!mounted || typeof document === "undefined") return null;

	const label = `${count} ${noun}${count === 1 ? "" : "s"} selected`;

	return createPortal(
		<div
			className="pointer-events-none fixed bottom-4 z-50 flex justify-center pr-16 pl-3 sm:bottom-6 sm:px-3"
			style={box ? { left: box.left, width: box.width } : { left: 0, right: 0 }}
		>
			<div
				data-state={open ? "open" : "closed"}
				inert={!open}
				className="t-selection-bar pointer-events-auto max-w-full"
			>
				<div
					role="toolbar"
					aria-label={label}
					className="flex max-w-full flex-wrap items-center justify-center gap-1 rounded-full border border-border/80 bg-popover/95 p-1 text-popover-foreground shadow-lg shadow-black/10 backdrop-blur-sm sm:flex-nowrap dark:shadow-black/40"
				>
					<div className="flex items-center gap-0.5">
						<button
							type="button"
							onClick={clear}
							aria-label="Clear selection"
							className={BAR_BUTTON}
						>
							<X className="size-4" />
						</button>
						<span
							aria-live="polite"
							className="px-2 text-sm font-medium tabular-nums"
						>
							{count} selected
						</span>
						<button
							type="button"
							onClick={allSelected ? clear : selectAll}
							disabled={busy}
							className={cn(BAR_BUTTON, "text-muted-foreground")}
						>
							{allSelected ? "Deselect all" : `Select all ${total}`}
						</button>
					</div>
					{children && (
						<>
							<span
								aria-hidden
								className="mx-1 hidden h-5 w-px bg-border sm:block"
							/>
							<div className="no-scrollbar flex max-w-full items-center gap-0.5 overflow-x-auto overflow-y-hidden">
								{children}
							</div>
						</>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}

export function SelectionAction({
	className,
	tone,
	type = "button",
	...props
}: ComponentProps<"button"> & { tone?: "danger" }) {
	return (
		<button
			type={type}
			className={cn(
				BAR_BUTTON,
				tone === "danger" &&
					"text-red-600 hover:bg-red-500/10 hover:text-red-600 dark:text-red-400 dark:hover:text-red-400",
				className,
			)}
			{...props}
		/>
	);
}
