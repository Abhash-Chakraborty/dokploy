import { useEffect, useRef, useState } from "react";
import { cn } from "~/lib/utils";

/**
 * One line of text that never widens its row. Too long to fit, it ends in an
 * ellipsis and scrolls to show the rest while the row is hovered or focused.
 */
export function MarqueeText({
	text,
	className,
}: {
	text: string;
	className?: string;
}) {
	const outer = useRef<HTMLSpanElement>(null);
	const [overflow, setOverflow] = useState(0);

	useEffect(() => {
		const box = outer.current;
		if (!box) return;
		const measure = () =>
			setOverflow(Math.max(0, box.scrollWidth - box.clientWidth));
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(box);
		return () => observer.disconnect();
	}, [text]);

	return (
		<span
			ref={outer}
			title={overflow ? text : undefined}
			className={cn(
				"t-marquee block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap",
				className,
			)}
			style={
				overflow
					? ({
							"--marquee-shift": `-${overflow}px`,
							"--marquee-time": `${Math.min(12, Math.max(3, overflow / 40))}s`,
						} as React.CSSProperties)
					: undefined
			}
			data-overflow={overflow ? "" : undefined}
		>
			<span className="t-marquee-text">{text}</span>
		</span>
	);
}
