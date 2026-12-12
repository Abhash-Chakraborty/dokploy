import { Bot } from "lucide-react";
import { useRef } from "react";
import { AgentCursor } from "~/components/assistant/agent-cursor";
import {
	clampWidth,
	MIN_WIDTH,
	maxWidth,
	useAssistantDock,
} from "~/components/assistant/assistant-context";
import { AssistantPanel } from "~/components/assistant/assistant-panel";
import { Button } from "~/components/ui/button";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetTitle,
} from "~/components/ui/sheet";
import { useIsMobile } from "~/hooks/use-mobile";
import { cn } from "~/lib/utils";

const ResizeHandle = () => {
	const dock = useAssistantDock();
	const start = useRef<{ x: number; width: number } | null>(null);
	return (
		// biome-ignore lint/a11y/useSemanticElements: a draggable splitter, with arrow keys for keyboard use
		<div
			role="separator"
			aria-orientation="vertical"
			aria-label="Resize the assistant"
			aria-valuemin={MIN_WIDTH}
			aria-valuemax={maxWidth()}
			aria-valuenow={dock.width}
			tabIndex={0}
			onPointerDown={(event) => {
				event.currentTarget.setPointerCapture(event.pointerId);
				start.current = { x: event.clientX, width: dock.width };
				dock.setResizing(true);
			}}
			onPointerMove={(event) => {
				if (!start.current) return;
				dock.setWidth(start.current.width + (start.current.x - event.clientX));
			}}
			onPointerUp={() => {
				start.current = null;
				dock.setResizing(false);
			}}
			onDoubleClick={() => dock.setWidth(420)}
			onKeyDown={(event) => {
				if (event.key === "ArrowLeft") dock.setWidth(dock.width + 24);
				if (event.key === "ArrowRight") dock.setWidth(dock.width - 24);
			}}
			className="group/resize absolute inset-y-0 -left-1.5 z-10 w-3 cursor-col-resize touch-none focus-visible:outline-none"
		>
			<span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-transparent transition-colors duration-100 group-hover/resize:bg-ring group-focus-visible/resize:bg-ring" />
		</div>
	);
};

/**
 * The assistant, docked at the right of every dashboard page. It takes its
 * width from the main area instead of covering it, stays open while you
 * move between pages, and becomes a full-screen sheet on phones.
 */
export const AiSidebar = () => {
	const dock = useAssistantDock();
	const isMobile = useIsMobile();
	const width = dock.fullscreen ? "100vw" : `${clampWidth(dock.width)}px`;
	const animate = dock.resizing
		? ""
		: "duration-300 ease-out motion-reduce:transition-none";

	return (
		<>
			{!isMobile && (
				<div
					aria-hidden
					className={cn("hidden shrink-0 transition-[width] md:block", animate)}
					style={{ width: dock.open && !dock.fullscreen ? width : 0 }}
				/>
			)}
			{!isMobile && (
				<aside
					data-assistant-panel
					aria-label="Assistant"
					aria-hidden={!dock.open}
					inert={!dock.open || undefined}
					data-working={dock.acting || dock.streaming}
					className={cn(
						"assistant-edge fixed inset-y-0 right-0 hidden flex-col border-l border-border/70 bg-background transition-[width,transform] md:flex",
						dock.fullscreen ? "z-40" : "z-30",
						dock.open ? "translate-x-0" : "translate-x-full",
						animate,
					)}
					style={{ width }}
				>
					{!dock.fullscreen && <ResizeHandle />}
					<AssistantPanel />
				</aside>
			)}
			{isMobile && (
				<Sheet open={dock.open} onOpenChange={dock.setOpen}>
					<SheetContent
						side="right"
						showCloseButton={false}
						data-assistant-panel
						data-working={dock.acting || dock.streaming}
						className="assistant-edge w-full gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-none"
					>
						<SheetTitle className="sr-only">Assistant</SheetTitle>
						<SheetDescription className="sr-only">
							Ask about Dokploy or let it act with your access.
						</SheetDescription>
						<AssistantPanel />
					</SheetContent>
				</Sheet>
			)}
			<Button
				variant="outline"
				size="icon"
				onClick={dock.toggle}
				aria-label={dock.open ? "Close the assistant" : "Open the assistant"}
				aria-expanded={dock.open}
				title="Assistant (Ctrl+I)"
				className={cn(
					"fixed right-4 bottom-4 z-40 rounded-full shadow-md transition-[opacity,transform] duration-200",
					dock.open && "pointer-events-none scale-90 opacity-0",
				)}
			>
				<Bot className="size-5" />
			</Button>
			<AgentCursor acting={dock.acting} />
		</>
	);
};
