import { useSyncExternalStore } from "react";
import { cn } from "~/lib/utils";
import { cursorStore } from "./ui-agent";

/**
 * The assistant's pointer: it glides to each control before acting, says
 * what it's doing, and the page edge turns while it works. Clicks pass
 * through; Esc or Stop in the panel ends it.
 */
export const AgentCursor = ({ acting }: { acting: boolean }) => {
	const state = useSyncExternalStore(
		cursorStore.subscribe,
		cursorStore.get,
		cursorStore.get,
	);
	const show = acting && state.visible;
	return (
		<>
			<div
				aria-hidden
				data-working={acting}
				className="assistant-edge pointer-events-none fixed inset-0 z-[70]"
			/>
			{show && state.ring && (
				<div
					aria-hidden
					className="pointer-events-none fixed z-[71] rounded-lg ring-2 ring-primary/70 ring-offset-2 ring-offset-background transition-all duration-300 ease-out motion-reduce:transition-none"
					style={{
						top: state.ring.top,
						left: state.ring.left,
						width: state.ring.width,
						height: state.ring.height,
					}}
				/>
			)}
			<div
				role="status"
				aria-live="polite"
				className={cn(
					"pointer-events-none fixed top-0 left-0 z-[72] transition-[transform,opacity] duration-300 ease-out motion-reduce:transition-none",
					show ? "opacity-100" : "opacity-0",
				)}
				style={{ transform: `translate(${state.x}px, ${state.y}px)` }}
			>
				<svg
					aria-hidden
					width="22"
					height="22"
					viewBox="0 0 22 22"
					className={cn(
						"drop-shadow-md transition-transform duration-100",
						state.pressing && "scale-[0.85]",
					)}
				>
					<path
						d="M3 2.5 L18 10 L11 12 L8.5 19 Z"
						className="fill-foreground stroke-background"
						strokeWidth="1.5"
						strokeLinejoin="round"
					/>
				</svg>
				{state.label && (
					<span className="mt-1 ml-4 block max-w-64 truncate rounded-full bg-foreground px-2.5 py-1 text-xs font-medium text-background shadow-md">
						{state.label}
					</span>
				)}
			</div>
		</>
	);
};
