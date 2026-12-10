import type { ReactNode } from "react";
import { cn } from "~/lib/utils";

// Hairlines come from a 1px gap over a border-coloured ground, so dividers
// stay correct however the grid wraps and never sit against a cell's text.
export function StatStrip({
	children,
	className,
}: {
	children: ReactNode;
	className?: string;
}) {
	return (
		<dl
			className={cn(
				"grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border lg:grid-cols-4",
				className,
			)}
		>
			{children}
		</dl>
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
			className={cn(
				"flex min-w-0 flex-col gap-1 bg-background px-4 py-3",
				className,
			)}
		>
			<dt className="flex min-w-0 items-center gap-2 text-[13px] leading-5 text-muted-foreground">
				<span className="truncate">{label}</span>
				{badge}
			</dt>
			<dd className="truncate text-2xl leading-8 font-semibold tracking-tight tabular-nums">
				{value}
			</dd>
			{caption ? (
				<dd className="truncate text-xs leading-4 text-muted-foreground tabular-nums">
					{caption}
				</dd>
			) : null}
		</div>
	);
}

export function ChartFrame({
	title,
	description,
	action,
	children,
	className,
}: {
	title: ReactNode;
	description?: ReactNode;
	action?: ReactNode;
	children: ReactNode;
	className?: string;
}) {
	return (
		<section
			className={cn(
				"flex min-w-0 flex-col gap-3 rounded-lg border border-border p-4",
				className,
			)}
		>
			<header className="flex min-w-0 items-start justify-between gap-3">
				<div className="flex min-w-0 flex-col gap-0.5">
					<h3 className="text-sm leading-5 font-medium">{title}</h3>
					{description ? (
						<p className="text-[13px] leading-5 text-muted-foreground tabular-nums">
							{description}
						</p>
					) : null}
				</div>
				{action ? (
					<div className="flex shrink-0 items-center gap-2">{action}</div>
				) : null}
			</header>
			{children}
		</section>
	);
}
