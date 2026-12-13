import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { cn } from "~/lib/utils";

/**
 * A list that stops growing at `maxHeight` and scrolls inside its tile, with
 * soft edges that show there is more above or below. Keeps long lists (open
 * ports, devices, rules) from stretching the whole page and the tile beside it.
 */
export function ScrollList({
	children,
	maxHeight = "26rem",
	className,
	label,
}: {
	children: ReactNode;
	maxHeight?: string;
	className?: string;
	label?: string;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const [edges, setEdges] = useState({ top: false, bottom: false });

	const measure = useCallback(() => {
		const node = ref.current;
		if (!node) return;
		const top = node.scrollTop > 2;
		const bottom = node.scrollTop + node.clientHeight < node.scrollHeight - 2;
		setEdges((current) =>
			current.top === top && current.bottom === bottom
				? current
				: { top, bottom },
		);
	}, []);

	useEffect(() => {
		const node = ref.current;
		if (!node) return;
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		for (const child of Array.from(node.children)) observer.observe(child);
		return () => observer.disconnect();
	}, [measure]);

	const mask =
		edges.top && edges.bottom
			? "[mask-image:linear-gradient(to_bottom,transparent,black_1.5rem,black_calc(100%-1.5rem),transparent)]"
			: edges.top
				? "[mask-image:linear-gradient(to_bottom,transparent,black_1.5rem)]"
				: edges.bottom
					? "[mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)]"
					: "";

	return (
		// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard
		<div
			ref={ref}
			onScroll={measure}
			tabIndex={edges.top || edges.bottom ? 0 : undefined}
			role={label ? "region" : undefined}
			aria-label={label}
			style={{ maxHeight }}
			className={cn(
				"t-scroll-list min-h-0 overflow-y-auto overscroll-contain focus-visible:outline-none",
				mask,
				className,
			)}
		>
			{children}
		</div>
	);
}
