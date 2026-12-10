import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

/**
 * A thin bar at the top while a route loads. Route loaders and beforeLoad
 * guards wait on the server before anything changes; without this the
 * dashboard looked like it ignored the click.
 */
export const RouteProgress = () => {
	const pending = useRouterState({ select: (s) => s.status === "pending" });
	const [progress, setProgress] = useState<number | null>(null);
	const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

	useEffect(() => {
		const clear = () => {
			for (const timer of timers.current) clearTimeout(timer);
			timers.current = [];
		};
		clear();
		if (pending) {
			// Fast navigations finish before the bar would show; skip the flash.
			timers.current.push(
				setTimeout(() => setProgress(30), 80),
				setTimeout(() => setProgress(60), 400),
				setTimeout(() => setProgress(80), 1200),
			);
		} else {
			setProgress((current) => (current === null ? null : 100));
			timers.current.push(setTimeout(() => setProgress(null), 200));
		}
		return clear;
	}, [pending]);

	if (progress === null) return null;
	return (
		<div
			aria-hidden
			className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-0.5"
		>
			<div
				className="h-full bg-foreground/70 transition-[width,opacity] duration-200 ease-out"
				style={{ width: `${progress}%`, opacity: progress === 100 ? 0 : 1 }}
			/>
		</div>
	);
};
