import { Link, type LinkProps } from "@tanstack/react-router";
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
			className={cn("flex items-start justify-between gap-6 py-3", className)}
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
	hints,
	className,
}: {
	icon?: LucideIcon;
	title: ReactNode;
	description?: ReactNode;
	action?: ReactNode;
	/** Short next steps, shown as small text under the description. */
	hints?: ReactNode[];
	className?: string;
}) {
	return (
		<div className={cn("flex min-w-0 items-start gap-3 py-3", className)}>
			{Icon && (
				<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
					<Icon className="size-4" aria-hidden />
				</span>
			)}
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<p className="text-sm leading-5 font-medium">{title}</p>
				{description && (
					<p className="max-w-prose text-[13px] leading-5 text-muted-foreground">
						{description}
					</p>
				)}
				{hints && hints.length > 0 && (
					<ul className="mt-1 flex max-w-prose flex-col gap-0.5 text-xs leading-5 text-muted-foreground">
						{hints.map((hint, index) => (
							<li key={index}>{hint}</li>
						))}
					</ul>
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

// Compact below the tablet breakpoint so a strip of four never pushes the
// list under it off a phone screen.
export function StatTile({
	label,
	value,
	hint,
	to,
	className,
}: {
	label: ReactNode;
	value: ReactNode;
	hint?: ReactNode;
	to?: LinkProps["to"];
	className?: string;
}) {
	const classes = cn(
		"t-tile-enter col-span-1 flex min-w-0 flex-col gap-0.5 rounded-xl border border-border/70 bg-card/40 px-3 py-2.5 @3xl/bento:col-span-3 @3xl/bento:gap-1 @3xl/bento:px-4 @3xl/bento:py-3.5",
		to &&
			"transition-colors duration-100 hover:border-foreground/30 hover:bg-muted/30",
		className,
	);
	const body = (
		<>
			<span className="truncate text-xs text-muted-foreground @3xl/bento:text-[13px]">
				{label}
			</span>
			<span className="text-lg leading-7 font-semibold tracking-tight tabular-nums @3xl/bento:text-2xl @3xl/bento:leading-8">
				{value}
			</span>
			{hint && (
				<span className="hidden truncate text-xs text-muted-foreground @3xl/bento:block">
					{hint}
				</span>
			)}
		</>
	);
	if (to) {
		return (
			<Link to={to} data-slot="tile" className={classes}>
				{body}
			</Link>
		);
	}
	return (
		<div data-slot="tile" className={classes}>
			{body}
		</div>
	);
}
