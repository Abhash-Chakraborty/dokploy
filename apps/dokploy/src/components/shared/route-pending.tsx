import { useEffect, useState } from "react";
import { Button } from "~/components/ui/button";

const SLOW_AFTER_MS = 10_000;

export function RoutePending() {
	const [slow, setSlow] = useState(false);

	useEffect(() => {
		const timer = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS);
		return () => window.clearTimeout(timer);
	}, []);

	return (
		<div
			role="status"
			aria-live="polite"
			className="flex min-h-[50vh] w-full flex-col items-start justify-center gap-3 px-4 sm:px-6"
		>
			<p className="text-sm text-muted-foreground">
				{slow ? "This is taking longer than usual." : "Loading"}
			</p>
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
	);
}
