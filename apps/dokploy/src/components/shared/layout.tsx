import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "~/lib/utils";

export function Section({
	title,
	description,
	actions,
	children,
	className,
	id,
}: {
	title?: ReactNode;
	description?: ReactNode;
	actions?: ReactNode;
	children?: ReactNode;
	className?: string;
	id?: string;
}) {
	return (
		<section
			id={id}
			className={cn(
				"flex min-w-0 flex-col gap-4 border-t border-border/70 pt-6 first:border-t-0 first:pt-0",
				className,
			)}
		>
			{(title || actions) && (
				<SectionHeader
					title={title}
					description={description}
					actions={actions}
				/>
			)}
			{children}
		</section>
	);
}

export function SectionHeader({
	title,
	description,
	actions,
	className,
}: {
	title?: ReactNode;
	description?: ReactNode;
	actions?: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between",
				className,
			)}
		>
			<div className="flex min-w-0 flex-col gap-0.5">
				{title && (
					<h2 className="text-base leading-6 font-semibold tracking-tight">
						{title}
					</h2>
				)}
				{description && (
					<p className="text-[13px] leading-5 text-muted-foreground">
						{description}
					</p>
				)}
			</div>
			{actions && (
				<div className="flex shrink-0 flex-wrap items-center gap-2">
					{actions}
				</div>
			)}
		</div>
	);
}

// The control sits beside its label: a row stretched across a wide window
// leaves the switch a full screen away from what it changes.
export function SettingRow({
	label,
	description,
	control,
	htmlFor,
	className,
}: {
	label: ReactNode;
	description?: ReactNode;
	control: ReactNode;
	htmlFor?: string;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"flex items-start justify-between gap-6 py-3",
				className,
			)}
		>
			<div className="flex min-w-0 flex-col gap-0.5">
				<label htmlFor={htmlFor} className="text-sm leading-5 font-medium">
					{label}
				</label>
				{description && (
					<p className="text-[13px] leading-5 text-muted-foreground">
						{description}
					</p>
				)}
			</div>
			<div className="flex shrink-0 items-center gap-2 pt-0.5">{control}</div>
		</div>
	);
}

export function KeyValueList({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<dl
			className={cn(
				"grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-6 gap-y-2.5 text-sm leading-5",
				className,
			)}
		>
			{children}
		</dl>
	);
}

export function KeyValue({
	label,
	children,
}: {
	label: ReactNode;
	children: ReactNode;
}) {
	return (
		<>
			<dt className="truncate text-muted-foreground">{label}</dt>
			<dd className="flex min-w-0 items-center gap-2">{children}</dd>
		</>
	);
}

export function FormGrid({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-x-4 gap-y-4",
				className,
			)}
		>
			{children}
		</div>
	);
}

export function FormActions({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<div className={cn("flex flex-wrap items-center gap-2 pt-2", className)}>
			{children}
		</div>
	);
}

export function EmptyState({
	icon: Icon,
	title,
	description,
	action,
	className,
}: {
	icon?: LucideIcon;
	title: ReactNode;
	description?: ReactNode;
	action?: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"flex min-w-0 items-start gap-3 rounded-lg border border-dashed border-border px-4 py-4",
				className,
			)}
		>
			{Icon && (
				<span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
					<Icon className="size-4" aria-hidden />
				</span>
			)}
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<p className="text-sm leading-5 font-medium">{title}</p>
				{description && (
					<p className="text-[13px] leading-5 text-muted-foreground">
						{description}
					</p>
				)}
				{action && <div className="flex flex-wrap gap-2 pt-2">{action}</div>}
			</div>
		</div>
	);
}

export type TileSpan = 3 | 4 | 5 | 6 | 7 | 8 | 9 | 12;

export const SPAN: Record<TileSpan, string> = {
	3: "@5xl/bento:col-span-3",
	4: "@3xl/bento:col-span-3 @5xl/bento:col-span-4",
	5: "@3xl/bento:col-span-3 @5xl/bento:col-span-5",
	6: "@3xl/bento:col-span-3 @5xl/bento:col-span-6",
	7: "@3xl/bento:col-span-6 @5xl/bento:col-span-7",
	8: "@3xl/bento:col-span-6 @5xl/bento:col-span-8",
	9: "@3xl/bento:col-span-6 @5xl/bento:col-span-9",
	12: "@3xl/bento:col-span-6 @5xl/bento:col-span-12",
};

// Tiles reflow by the width of the content area, not the window, so a
// collapsed sidebar gives the page more columns.
export function Bento({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<div className="@container/bento w-full min-w-0">
			<div
				data-bento
				className={cn(
					"grid grid-cols-2 items-stretch gap-3 @lg/bento:gap-4 @3xl/bento:grid-cols-6 @5xl/bento:grid-cols-12 @5xl/bento:gap-5 @[92rem]/bento:gap-6",
					className,
				)}
			>
				{children}
			</div>
		</div>
	);
}

export function Tile({
	span = 6,
	title,
	description,
	actions,
	children,
	footer,
	className,
	bodyClassName,
	id,
}: {
	span?: TileSpan;
	title?: ReactNode;
	description?: ReactNode;
	actions?: ReactNode;
	children?: ReactNode;
	footer?: ReactNode;
	className?: string;
	bodyClassName?: string;
	id?: string;
}) {
	return (
		<section
			id={id}
			data-slot="tile"
			className={cn(
				"t-tile-enter flex min-w-0 flex-col rounded-xl border border-border/70 bg-card/40 transition-colors duration-100 hover:border-border",
				SPAN[span],
				className,
			)}
		>
			{(title || actions) && (
				<SectionHeader
					title={title}
					description={description}
					actions={actions}
					className="px-4 pt-4 pb-3 sm:px-5"
				/>
			)}
			<div
				className={cn(
					"flex min-w-0 flex-1 flex-col gap-3 px-4 pb-4 sm:px-5",
					!(title || actions) && "pt-4",
					bodyClassName,
				)}
			>
				{children}
			</div>
			{footer && (
				<div className="flex flex-wrap items-center gap-2 border-t border-border/70 px-4 py-3 sm:px-5">
					{footer}
				</div>
			)}
		</section>
	);
}

export function StatTile({
	label,
	value,
	hint,
	className,
}: {
	label: ReactNode;
	value: ReactNode;
	hint?: ReactNode;
	className?: string;
}) {
	return (
		<div
			data-slot="tile"
			className={cn(
				"t-tile-enter col-span-1 flex min-w-0 flex-col gap-1 rounded-xl border border-border/70 bg-card/40 px-4 py-3.5 @3xl/bento:col-span-3",
				className,
			)}
		>
			<span className="truncate text-[13px] text-muted-foreground">
				{label}
			</span>
			<span className="text-2xl leading-8 font-semibold tracking-tight tabular-nums">
				{value}
			</span>
			{hint && (
				<span className="truncate text-xs text-muted-foreground">{hint}</span>
			)}
		</div>
	);
}
