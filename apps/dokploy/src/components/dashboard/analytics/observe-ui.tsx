import {
	Children,
	type CSSProperties,
	isValidElement,
	type ReactNode,
} from "react";
import { Tile, type TileSpan } from "~/components/shared/layout";
import { useShowAfter } from "~/components/shared/skeletons";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";

// Every chart tile draws its plot at the same height, so tiles in a row line up
// whichever metric they show.
export const PLOT_CLASS = "aspect-auto h-[150px] w-full sm:h-[180px]";

// Axis ticks in megabytes, short enough that a narrow plot keeps its scale.
export const compactMb = (mb: number) => {
	if (!Number.isFinite(mb) || mb <= 0) return "0";
	if (mb >= 1e6) return `${+(mb / 1e6).toFixed(1)} TB`;
	if (mb >= 1e3) return `${+(mb / 1e3).toFixed(1)} GB`;
	if (mb >= 1) return `${+mb.toFixed(0)} MB`;
	return `${+(mb * 1e3).toFixed(0)} kB`;
};

// Stats are separate tiles in their own grid: one row on desktop whatever the
// count, two across on phones. It carries its own container so it also works
// outside a Bento.
export function StatStrip({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	const count = Children.toArray(children).filter(isValidElement).length;
	return (
		<div className="@container/bento w-full min-w-0">
			<dl
				style={{ "--stat-cols": Math.max(count, 1) } as CSSProperties}
				className={cn(
					"grid grid-cols-2 gap-3 @lg/bento:gap-4 @5xl/bento:grid-cols-[repeat(var(--stat-cols),minmax(0,1fr))] @5xl/bento:gap-5 @[92rem]/bento:gap-6",
					className,
				)}
			>
				{children}
			</dl>
		</div>
	);
}

export function Stat({
	label,
	value,
	caption,
	badge,
	className,
}: {
	label: ReactNode;
	value: ReactNode;
	caption?: ReactNode;
	badge?: ReactNode;
	className?: string;
}) {
	return (
		<div
			data-slot="tile"
			className={cn(
				"t-tile-enter flex min-w-0 flex-col gap-0.5 rounded-xl border border-border/70 bg-card/40 px-3 py-2.5 @3xl/bento:gap-1 @3xl/bento:px-4 @3xl/bento:py-3.5",
				className,
			)}
		>
			<dt className="flex min-w-0 items-center gap-2 text-xs leading-5 text-muted-foreground @3xl/bento:text-[13px]">
				<span className="truncate">{label}</span>
				{badge}
			</dt>
			<dd className="truncate text-lg leading-7 font-semibold tracking-tight tabular-nums @3xl/bento:text-2xl @3xl/bento:leading-8">
				{value}
			</dd>
			{caption ? (
				<dd
					className="hidden truncate text-xs leading-4 text-muted-foreground tabular-nums @3xl/bento:block"
					title={typeof caption === "string" ? caption : undefined}
				>
					{caption}
				</dd>
			) : null}
		</div>
	);
}

export function StatStripSkeleton({ count = 4 }: { count?: number }) {
	const show = useShowAfter();
	return (
		<StatStrip>
			{Array.from({ length: count }, (_, index) => (
				<div
					key={index}
					aria-hidden
					className={cn(
						"flex flex-col gap-2 rounded-xl border border-border/60 px-4 py-3.5",
						!show && "invisible",
					)}
				>
					<Skeleton className="h-3.5 w-20" />
					<Skeleton className="h-7 w-24" />
					<Skeleton className="h-3 w-28 opacity-70" />
				</div>
			))}
		</StatStrip>
	);
}

// The latest reading sits on the right of a chart tile's header, so the number
// is read before the trend.
export function Reading({
	value,
	unit,
	className,
}: {
	value: ReactNode;
	unit?: ReactNode;
	className?: string;
}) {
	return (
		<span
			className={cn(
				"text-xl leading-7 font-semibold tracking-tight tabular-nums",
				className,
			)}
		>
			{value}
			{unit ? (
				<span className="ml-1 text-[13px] font-normal text-muted-foreground">
					{unit}
				</span>
			) : null}
		</span>
	);
}

// A legend that carries each series' latest value, so a two-series chart needs
// no legend under its plot.
export function SeriesLegend({
	items,
}: {
	items: { label: ReactNode; value?: ReactNode; color: string }[];
}) {
	return (
		<span className="flex flex-wrap items-center gap-x-3 gap-y-1">
			{items.map((item, index) => (
				<span
					key={index}
					className="inline-flex items-center gap-1.5 tabular-nums"
				>
					<span
						aria-hidden
						className="size-2 shrink-0 rounded-[2px]"
						style={{ background: item.color }}
					/>
					<span>{item.label}</span>
					{item.value !== undefined ? (
						<span className="text-foreground">{item.value}</span>
					) : null}
				</span>
			))}
		</span>
	);
}

export function ChartFrame({
	title,
	description,
	reading,
	action,
	span = 6,
	children,
	className,
}: {
	title: ReactNode;
	description?: ReactNode;
	reading?: ReactNode;
	action?: ReactNode;
	span?: TileSpan;
	children: ReactNode;
	className?: string;
}) {
	return (
		<Tile
			span={span}
			title={title}
			description={description}
			actions={
				reading || action ? (
					<>
						{reading}
						{action}
					</>
				) : undefined
			}
			className={className}
		>
			{children}
		</Tile>
	);
}

export function ChartSkeleton({
	span = 6,
	meter = false,
}: {
	span?: TileSpan;
	meter?: boolean;
}) {
	const show = useShowAfter();
	return (
		<Tile
			span={span}
			className={cn("pointer-events-none", !show && "[&>*]:invisible")}
		>
			<div aria-hidden className="flex flex-col gap-3">
				<div className="flex items-start justify-between gap-3">
					<div className="flex flex-col gap-1.5">
						<Skeleton className="h-4 w-24" />
						<Skeleton className="h-3 w-40 opacity-70" />
					</div>
					<Skeleton className="h-6 w-16" />
				</div>
				{meter ? <Skeleton className="h-1.5 w-full" /> : null}
				<Skeleton className="h-[150px] w-full sm:h-[180px]" />
			</div>
		</Tile>
	);
}
