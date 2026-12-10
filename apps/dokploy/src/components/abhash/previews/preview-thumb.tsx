import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "@ui-sdk/react/hover-card";
import { ImageOff } from "lucide-react";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import {
	capturedAgo,
	diffSummary,
	hostOf,
	type PreviewRow,
	previewSrc,
} from "./format";

const frame =
	"block shrink-0 overflow-hidden rounded-[5px] border border-border/70 bg-muted";

export const thumbSize = "h-[35px] w-14";

export function PreviewThumb({
	row,
	className,
}: {
	row: PreviewRow | undefined;
	className?: string;
}) {
	if (!row) return null;

	if (row.status === "pending" && !row.capturedAt) {
		return (
			<span
				className={cn(
					frame,
					thumbSize,
					"animate-pulse motion-reduce:animate-none",
					className,
				)}
			>
				<span className="sr-only">Capturing</span>
			</span>
		);
	}

	if (row.status !== "done" && row.status !== "pending") {
		const label =
			row.status === "failed" ? "Preview capture failed" : "Not captured";
		return (
			<Tooltip toggleable>
				<TooltipTrigger
					aria-label={`${label}: ${row.error ?? "no reason given"}`}
					className={cn(
						frame,
						thumbSize,
						"grid place-items-center border-dashed bg-transparent text-muted-foreground/70 outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
						className,
					)}
				>
					<ImageOff className="size-3.5" aria-hidden />
				</TooltipTrigger>
				<TooltipContent className="flex-col items-start gap-0.5">
					<span className="font-medium">{label}</span>
					{row.error && (
						<span className="text-muted-foreground">{row.error}</span>
					)}
				</TooltipContent>
			</Tooltip>
		);
	}

	return (
		<HoverCard delay={350} closeDelay={150}>
			<HoverCardTrigger
				href={previewSrc(row, "desktop.webp")}
				target="_blank"
				rel="noreferrer"
				aria-label={`Screenshot of ${row.title || hostOf(row.url) || "the site"}, captured ${capturedAgo(row)}`}
				className={cn(
					frame,
					thumbSize,
					"outline-none transition-[border-color] duration-100 hover:border-foreground/30 hover:duration-0 focus-visible:ring-2 focus-visible:ring-ring/60 data-open:border-foreground/40",
					className,
				)}
			>
				<img
					src={previewSrc(row, "desktop-thumb.webp")}
					alt=""
					width={56}
					height={35}
					loading="lazy"
					decoding="async"
					className="size-full object-cover object-top"
				/>
			</HoverCardTrigger>
			<HoverCardContent
				side="right"
				align="start"
				sideOffset={8}
				collisionPadding={12}
				className={cn(
					"z-50 w-[min(34rem,calc(100vw-1.5rem))] origin-(--transform-origin) rounded-lg bg-popover p-3 text-popover-foreground shadow-overlay",
					"transition-[opacity,scale] duration-150 ease-out data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-starting-style:scale-[0.97] data-starting-style:opacity-0 motion-reduce:transition-opacity",
				)}
			>
				<PreviewCardBody row={row} />
			</HoverCardContent>
		</HoverCard>
	);
}

function PreviewCardBody({ row }: { row: PreviewRow }) {
	return (
		<div className="flex flex-col gap-2.5">
			<div className="flex items-start gap-2.5">
				<img
					src={previewSrc(row, "desktop-thumb.webp")}
					srcSet={`${previewSrc(row, "desktop-thumb.webp")} 480w, ${previewSrc(row, "desktop.webp")} 1440w`}
					sizes="400px"
					alt={`Desktop screenshot of ${hostOf(row.url)}`}
					width={400}
					height={250}
					decoding="async"
					className="aspect-[16/10] min-w-0 flex-1 rounded-md border border-border/60 bg-muted object-cover object-top"
				/>
				<img
					src={previewSrc(row, "mobile-thumb.webp")}
					alt={`Phone screenshot of ${hostOf(row.url)}`}
					width={116}
					height={251}
					decoding="async"
					className="aspect-[390/844] w-[22%] shrink-0 rounded-md border border-border/60 bg-muted object-cover object-top"
				/>
			</div>
			<div className="flex min-w-0 flex-col gap-0.5 text-[13px]">
				{row.title && <span className="truncate font-medium">{row.title}</span>}
				{row.url && (
					<a
						href={row.url}
						target="_blank"
						rel="noreferrer"
						className="truncate text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
					>
						{hostOf(row.url)}
					</a>
				)}
				<span className="text-xs text-muted-foreground">
					Captured {capturedAgo(row)}
					{" · "}
					{diffSummary(row)}
				</span>
			</div>
		</div>
	);
}
