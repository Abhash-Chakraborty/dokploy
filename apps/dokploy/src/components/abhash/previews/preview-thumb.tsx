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
	diffSummary,
	hostOf,
	isInternal,
	type PreviewRow,
	previewName,
	previewSrc,
	takenAgo,
} from "./format";

const frame =
	"block shrink-0 overflow-hidden rounded-[5px] border border-border/70 bg-muted";

export const thumbSize = "h-[35px] w-14";

export function PreviewThumb({
	row,
	className,
	earlier,
	note,
}: {
	row: PreviewRow | undefined;
	className?: string;
	note?: string;
	/** Shows this capture in place of a deploy that has none, with the reason. */
	earlier?: { row: PreviewRow; reason: string | null };
}) {
	if (!row) return null;
	if (earlier && row.status !== "done" && row.status !== "pending") {
		return (
			<PreviewThumb
				row={earlier.row}
				note={`From an earlier deploy. ${earlier.reason ?? "This deploy has no preview."}`}
				className={cn("opacity-70", className)}
			/>
		);
	}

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
				<span className="sr-only">Taking a preview</span>
			</span>
		);
	}

	if (row.status !== "done" && row.status !== "pending") {
		const label = row.status === "failed" ? "Preview failed" : "No preview";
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
				aria-label={`${note ? "Earlier preview" : "Preview"} of ${previewName(row)}, taken ${takenAgo(row)}`}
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
				<PreviewCardBody row={row} note={note} />
			</HoverCardContent>
		</HoverCard>
	);
}

function PreviewCardBody({ row, note }: { row: PreviewRow; note?: string }) {
	return (
		<div className="flex flex-col gap-2.5">
			{note && (
				<span className="text-xs text-amber-600 dark:text-amber-400">
					{note}
				</span>
			)}
			<div className="flex items-start gap-2.5">
				<img
					src={previewSrc(row, "desktop-thumb.webp")}
					srcSet={`${previewSrc(row, "desktop-thumb.webp")} 480w, ${previewSrc(row, "desktop.webp")} 1440w`}
					sizes="400px"
					alt={`Desktop preview of ${previewName(row)}`}
					width={400}
					height={250}
					decoding="async"
					className="aspect-[16/10] min-w-0 flex-1 rounded-md border border-border/60 bg-muted object-cover object-top"
				/>
				<img
					src={previewSrc(row, "mobile-thumb.webp")}
					alt={`Phone preview of ${previewName(row)}`}
					width={116}
					height={251}
					decoding="async"
					className="aspect-[390/844] w-[22%] shrink-0 rounded-md border border-border/60 bg-muted object-cover object-top"
				/>
			</div>
			<div className="flex min-w-0 flex-col gap-0.5 text-[13px]">
				{row.title && <span className="truncate font-medium">{row.title}</span>}
				<PreviewAddress row={row} className="text-muted-foreground" />
				{row.error && (
					<span className="text-xs text-amber-600 dark:text-amber-400">
						{row.error}
					</span>
				)}
				<span className="text-xs text-muted-foreground">
					Taken {takenAgo(row)}
					{" · "}
					{diffSummary(row)}
				</span>
			</div>
		</div>
	);
}

export function PreviewAddress({
	row,
	className,
}: {
	row: PreviewRow;
	className?: string;
}) {
	if (!row.url) return null;
	// Container and host-port addresses only resolve on the server, so a link would lead nowhere.
	if (isInternal(row)) {
		return (
			<span className={cn("truncate", className)}>
				<span className="font-mono text-[12px]">{hostOf(row.url)}</span>
				<span className="text-muted-foreground"> · internal</span>
			</span>
		);
	}
	return (
		<a
			href={row.url}
			target="_blank"
			rel="noreferrer"
			className={cn(
				"truncate underline-offset-2 outline-none hover:underline focus-visible:underline",
				className,
			)}
		>
			{hostOf(row.url)}
		</a>
	);
}
