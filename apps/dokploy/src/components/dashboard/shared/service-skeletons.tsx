import { useShowAfter } from "~/components/shared/skeletons";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";

export function ProviderSkeleton() {
	const show = useShowAfter();
	if (!show) return <div aria-busy className="min-h-56" />;
	return (
		<div role="status" aria-label="Loading" className="flex flex-col gap-5">
			<div className="flex gap-5 border-b border-border/60 pb-3">
				{Array.from({ length: 6 }, (_, tab) => (
					<Skeleton key={tab} className="h-4 w-16" />
				))}
			</div>
			<div className="grid gap-4 @xl:grid-cols-2">
				{Array.from({ length: 4 }, (_, field) => (
					<div key={field} className="flex flex-col gap-2">
						<Skeleton className="h-3.5 w-24" />
						<Skeleton className="h-9 w-full" />
					</div>
				))}
			</div>
			<Skeleton className="h-9 w-20" />
		</div>
	);
}

export function LinesSkeleton({
	lines = 3,
	className,
}: {
	lines?: number;
	className?: string;
}) {
	const show = useShowAfter();
	if (!show) return <div aria-busy className={className} />;
	return (
		<div
			role="status"
			aria-label="Loading"
			className={cn("flex flex-col gap-2.5", className)}
		>
			{Array.from({ length: lines }, (_, line) => (
				<div key={line} className="flex items-center gap-2">
					<Skeleton className="size-4 shrink-0 rounded-full" />
					<Skeleton className="h-3.5" style={{ width: `${80 - line * 15}%` }} />
				</div>
			))}
		</div>
	);
}

// Same columns as the record grids it stands in for, so nothing jumps when
// the tiles arrive.
export const RECORD_GRID =
	"grid grid-cols-1 gap-3 @2xl:grid-cols-2 @6xl:grid-cols-3";

export function RecordGridSkeleton({
	count = 3,
	height = 104,
}: {
	count?: number;
	height?: number;
}) {
	const show = useShowAfter();
	if (!show) return <div aria-busy style={{ minHeight: height }} />;
	return (
		<div role="status" aria-label="Loading" className={RECORD_GRID}>
			{Array.from({ length: count }, (_, tile) => (
				<div
					key={tile}
					className="flex flex-col gap-3 rounded-lg border border-border/60 p-4"
					style={{ height }}
				>
					<div className="flex items-center justify-between gap-3">
						<Skeleton className="h-4 w-1/2" />
						<Skeleton className="h-6 w-16" />
					</div>
					<Skeleton className="h-3 w-3/4" />
					<Skeleton className="h-3 w-1/3" />
				</div>
			))}
		</div>
	);
}

export function EditorSkeleton({ title }: { title: string }) {
	const show = useShowAfter();
	return (
		<Card>
			<CardHeader>
				<CardTitle>{title}</CardTitle>
			</CardHeader>
			<CardContent>
				{show ? (
					<div
						role="status"
						aria-label="Loading"
						className="flex flex-col gap-4"
					>
						<Skeleton className="h-96 w-full rounded-lg" />
						<Skeleton className="h-9 w-20" />
					</div>
				) : (
					<div aria-busy className="h-96" />
				)}
			</CardContent>
		</Card>
	);
}

export function TabSkeleton() {
	const show = useShowAfter();
	if (!show) return <div aria-busy className="min-h-40" />;
	return (
		<div
			role="status"
			aria-label="Loading"
			className="flex flex-col gap-5 pt-6"
		>
			<div className="flex flex-col gap-2">
				<Skeleton className="h-4 w-40" />
				<Skeleton className="h-3 w-72 max-w-full opacity-70" />
			</div>
			<div className="flex flex-col gap-3">
				{Array.from({ length: 5 }, (_, row) => (
					<Skeleton
						key={row}
						className="h-12 w-full"
						style={{ opacity: 1 - row / 7 }}
					/>
				))}
			</div>
		</div>
	);
}
