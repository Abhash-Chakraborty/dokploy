import {
	TooltipContent as TooltipPopup,
	Tooltip as TooltipRoot,
	TooltipTrigger as TooltipTriggerPart,
} from "@ui-sdk/react/tooltip";
import * as React from "react";

import { cn } from "~/lib/utils";

const DelayContext = React.createContext<number | undefined>(undefined);

// ui-sdk needs no provider; this one only carries the delay its children ask for.
function TooltipProvider({
	delayDuration,
	children,
}: {
	delayDuration?: number;
	skipDelayDuration?: number;
	disableHoverableContent?: boolean;
	children?: React.ReactNode;
}) {
	return (
		<DelayContext.Provider value={delayDuration}>
			{children}
		</DelayContext.Provider>
	);
}

function Tooltip({
	delayDuration,
	disableHoverableContent: _disableHoverableContent,
	...props
}: React.ComponentProps<typeof TooltipRoot> & {
	delayDuration?: number;
	disableHoverableContent?: boolean;
}) {
	const inherited = React.useContext(DelayContext);
	return (
		<TooltipRoot delay={delayDuration ?? inherited ?? 300} {...props} />
	);
}

function TooltipTrigger({
	asChild,
	children,
	...props
}: React.ComponentProps<typeof TooltipTriggerPart> & { asChild?: boolean }) {
	if (asChild && React.isValidElement(children)) {
		return <TooltipTriggerPart render={children} {...props} />;
	}
	return <TooltipTriggerPart {...props}>{children}</TooltipTriggerPart>;
}

function TooltipContent({
	className,
	sideOffset = 6,
	children,
	...props
}: React.ComponentProps<typeof TooltipPopup>) {
	return (
		<TooltipPopup
			sideOffset={sideOffset}
			className={cn(
				"z-50 inline-flex w-fit max-w-xs origin-(--transform-origin) items-center gap-1.5 rounded-md bg-popover px-2.5 py-1.5 text-xs leading-relaxed text-popover-foreground shadow-overlay has-data-[slot=kbd]:pr-1.5",
				"transition-[opacity,scale] duration-150 ease-out data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 data-instant:transition-none motion-reduce:transition-none",
				className,
			)}
			{...props}
		>
			{children}
		</TooltipPopup>
	);
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
