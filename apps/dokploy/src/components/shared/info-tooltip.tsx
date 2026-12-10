import { Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

type Variant = "info" | "warning" | "critical";

// One convention across the app: a circle-i is information, a triangle is a
// warning. Anything that must be seen without hovering belongs in an
// AlertBlock instead.
const VARIANTS: Record<Variant, { Icon: typeof Info; className: string }> = {
	info: {
		Icon: Info,
		className: "text-muted-foreground/70 hover:text-foreground",
	},
	warning: {
		Icon: TriangleAlert,
		className: "text-amber-500/80 hover:text-amber-500",
	},
	critical: {
		Icon: TriangleAlert,
		className: "text-red-500/80 hover:text-red-500",
	},
};

interface InfoTooltipProps {
	content: ReactNode;
	variant?: Variant;
	className?: string;
	size?: number;
	side?: "top" | "right" | "bottom" | "left";
	label?: string;
}

export const InfoTooltip = ({
	content,
	variant = "info",
	className,
	size = 14,
	side = "top",
	label = "More information",
}: InfoTooltipProps) => {
	const { Icon } = VARIANTS[variant];
	return (
		<Tooltip delayDuration={100} toggleable>
				<TooltipTrigger asChild>
					<button
						type="button"
						aria-label={label}
						className={cn(
							"inline-flex shrink-0 items-center justify-center rounded-full align-middle transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
							VARIANTS[variant].className,
							className,
						)}
						// A hint inside a clickable card or a form label must not
						// trigger the card's link or focus the input.
						onClick={(event) => {
							event.preventDefault();
							event.stopPropagation();
						}}
					>
						<Icon style={{ width: size, height: size }} />
					</button>
				</TooltipTrigger>
					<TooltipContent
						side={side}
						sideOffset={6}
						collisionPadding={12}
						className="block max-w-sm rounded-lg border px-3 py-2 font-normal shadow-md [&_a]:underline [&_a]:underline-offset-2 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[11px]"
					>
						{content}
					</TooltipContent>
			</Tooltip>
	);
};
