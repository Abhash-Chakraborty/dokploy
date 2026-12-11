import { SPAN, type TileSpan } from "~/components/shared/layout";
import { useEffect, useState } from "react";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";

const SHOW_AFTER_MS = 200;

// Fast answers never flash a skeleton; slow ones get one after a beat.
export function useShowAfter(delay = SHOW_AFTER_MS) {
	const [show, setShow] = useState(delay <= 0);
	useEffect(() => {
		if (delay <= 0) return;
		const timer = window.setTimeout(() => setShow(true), delay);
		return () => window.clearTimeout(timer);
	}, [delay]);
	return show;
}

// Enough rows to fill what is left of the window below the list's top, so the
// skeleton never stops halfway down the screen or runs far past it.
export function useViewportRows(rowHeight: number, min = 3, max = 14) {
	const [rows, setRows] = useState(min + 3);
	useEffect(() => {
		const update = () =>
			setRows(
				Math.min(
					max,
					Math.max(min, Math.ceil((window.innerHeight - 220) / rowHeight)),
				),
			);
		update();
		window.addEventListener("resize", update);
		return () => window.removeEventListener("resize", update);
	}, [rowHeight, min, max]);
	return rows;
}

export function ListSkeleton({
	rowHeight = 56,
	columns = 3,
	className,
}: {
	rowHeight?: number;
	columns?: number;
	className?: string;
}) {
	const rows = useViewportRows(rowHeight);
	const show = useShowAfter();
	if (!show) return <div aria-busy className={cn("min-h-40", className)} />;
	return (
		<div
			role="status"
			aria-label="Loading"
			className={cn("flex flex-col", className)}
		>
			{Array.from({ length: rows }, (_, row) => (
				<div
					// biome-ignore lint/suspicious/noArrayIndexKey: placeholder rows have no identity
					key={row}
					className="flex items-center gap-3 border-b border-border/50"
					style={{ height: rowHeight, opacity: 1 - row / (rows + 2) }}
				>
					<Skeleton className="size-8 shrink-0 rounded-md" />
					<Skeleton className="h-3.5 w-[min(40%,14rem)]" />
					{Array.from({ length: columns - 1 }, (_, col) => (
						<Skeleton
							// biome-ignore lint/suspicious/noArrayIndexKey: placeholder cells have no identity
							key={col}
							className={cn(
								"hidden h-3.5 w-24 sm:block",
								col === 0 && "ml-auto",
							)}
						/>
					))}
				</div>
			))}
		</div>
	);
}

export function TileSkeleton({
	span = 6,
	lines = 3,
	className,
}: {
	span?: TileSpan;
	lines?: number;
	className?: string;
}) {
	const spanClass = SPAN[span];
	return (
		<div
			aria-hidden
			className={cn(
				"flex flex-col gap-3 rounded-xl border border-border/60 p-4 sm:p-5",
				spanClass,
				className,
			)}
		>
			<Skeleton className="h-4 w-32" />
			<Skeleton className="h-3 w-48 opacity-70" />
			<div className="mt-2 flex flex-col gap-2.5">
				{Array.from({ length: lines }, (_, line) => (
					<Skeleton
						// biome-ignore lint/suspicious/noArrayIndexKey: placeholder lines have no identity
						key={line}
						className="h-3.5"
						style={{ width: `${88 - line * 14}%` }}
					/>
				))}
			</div>
		</div>
	);
}
