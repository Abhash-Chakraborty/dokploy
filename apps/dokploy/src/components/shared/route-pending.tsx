import { useEffect, useState } from "react";
import { Bento } from "~/components/shared/layout";
import {
	TileSkeleton,
	useShowAfter,
	useViewportRows,
} from "~/components/shared/skeletons";
import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { cn } from "~/lib/utils";

const SLOW_AFTER_MS = 10_000;

// Shaped like a page (title, toolbar, rows) so content lands where the skeleton was.
export function RoutePending({ className }: { className?: string } = {}) {
	const [slow, setSlow] = useState(false);
	const show = useShowAfter();
	const rows = useViewportRows(40, 4, 12);

	useEffect(() => {
		const timer = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS);
		return () => window.clearTimeout(timer);
	}, []);

	return (
		<div
			role="status"
			aria-live="polite"
			className={cn("flex w-full flex-col gap-6 pt-4", className)}
		>
			<div className="flex min-h-14 items-start justify-between gap-4">
				{slow ? (
					<div className="flex flex-col gap-0.5">
						<p className="text-base leading-6 font-semibold">
							This is taking longer than usual
						</p>
						<p className="text-[13px] leading-5 text-muted-foreground">
							The server hasn't answered yet. Reloading usually helps.
						</p>
					</div>
				) : (
					<div className="flex flex-col gap-2">
						<span className="sr-only">Loading</span>
						<Skeleton className="h-6 w-48" />
						<Skeleton className="h-4 w-72 opacity-70" />
					</div>
				)}
				{slow && (
					<Button
						size="sm"
						variant="secondary"
						onClick={() => window.location.reload()}
					>
						Reload
					</Button>
				)}
			</div>
			{show && (
				<Bento>
					{[0, 1, 2, 3].map((stat) => (
						<div
							key={stat}
							aria-hidden
							className="col-span-1 flex flex-col gap-2 rounded-xl border border-border/60 px-4 py-3.5 @3xl/bento:col-span-3"
						>
							<Skeleton className="h-3 w-20" />
							<Skeleton className="h-7 w-12" />
							<Skeleton className="h-3 w-28 opacity-70" />
						</div>
					))}
					<TileSkeleton span={8} lines={rows} />
					<TileSkeleton span={4} lines={Math.max(3, Math.round(rows / 2))} />
				</Bento>
			)}
		</div>
	);
}

// Before the dashboard layout has loaded there is no sidebar or gutter yet, so draw both.
export function DashboardPending() {
	return (
		<div className="flex min-h-svh w-full">
			<div className="hidden w-64 shrink-0 flex-col gap-2 border-r border-border/70 p-3 md:flex">
				<span className="h-8 w-40 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
				{[0, 1, 2, 3, 4, 5].map((item) => (
					<span
						key={item}
						className="h-7 w-full animate-pulse rounded-md bg-muted/60 motion-reduce:animate-none"
					/>
				))}
			</div>
			<RoutePending className="px-4 pt-14 sm:px-6" />
		</div>
	);
}
