import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Bento, SPAN } from "~/components/shared/layout";
import { useShowAfter, useViewportRows } from "~/components/shared/skeletons";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";

// Three across at 1440, four across once the content area passes ~1480 px.
export const RECORD_SPAN = cn(SPAN[4], "@[92rem]/bento:col-span-3");

export function RecordTile({
	icon: Icon,
	media,
	title,
	meta,
	actions,
	children,
	className,
}: {
	icon?: LucideIcon;
	media?: ReactNode;
	title: ReactNode;
	meta?: ReactNode;
	actions?: ReactNode;
	children?: ReactNode;
	className?: string;
}) {
	return (
		<div
			data-slot="tile"
			className={cn(
				"t-tile-enter flex min-w-0 flex-col gap-3 rounded-xl border border-border/70 bg-card/40 p-4 transition-colors duration-100 hover:border-border",
				RECORD_SPAN,
				className,
			)}
		>
			<div className="flex min-w-0 items-start gap-3">
				{media ??
					(Icon && (
						<span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
							<Icon className="size-4" aria-hidden />
						</span>
					))}
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="truncate text-sm leading-5 font-medium">
						{title}
					</span>
					{meta && (
						<span className="truncate text-[13px] leading-5 text-muted-foreground">
							{meta}
						</span>
					)}
				</div>
				{actions && (
					<div className="-my-1 -mr-1.5 flex shrink-0 items-center gap-0.5">
						{actions}
					</div>
				)}
			</div>
			{children}
		</div>
	);
}

export function RecordGridSkeleton({
	tileHeight = 74,
	className,
}: {
	tileHeight?: number;
	className?: string;
}) {
	const rows = useViewportRows(tileHeight + 20, 1, 5);
	const show = useShowAfter();
	if (!show) return <div aria-busy className={cn("min-h-40", className)} />;
	return (
		<div role="status" aria-label="Loading" className={className}>
			<Bento>
				{Array.from({ length: rows * 3 }, (_, index) => (
					<div
						key={index}
						aria-hidden
						className={cn(
							"flex items-start gap-3 rounded-xl border border-border/60 p-4",
							RECORD_SPAN,
						)}
						style={{ minHeight: tileHeight }}
					>
						<Skeleton className="size-8 shrink-0 rounded-md" />
						<div className="flex min-w-0 flex-1 flex-col gap-2 pt-0.5">
							<Skeleton className="h-3.5 w-2/5" />
							<Skeleton className="h-3 w-3/5 opacity-70" />
						</div>
					</div>
				))}
			</Bento>
		</div>
	);
}
