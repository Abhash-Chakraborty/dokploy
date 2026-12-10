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
				"flex max-w-3xl items-start justify-between gap-6 py-3",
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
				"grid max-w-[960px] grid-cols-1 gap-x-4 gap-y-4 lg:grid-cols-2",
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
