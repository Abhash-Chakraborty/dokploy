import {
	ProgressIndicator,
	Progress as ProgressRoot,
	ProgressTrack,
} from "@ui-sdk/react/progress";
import type * as React from "react";

import { cn } from "~/lib/utils";

function Progress({
	className,
	value,
	...props
}: Omit<React.ComponentProps<typeof ProgressRoot>, "value"> & {
	value?: number | null;
}) {
	return (
		<ProgressRoot
			value={value ?? 0}
			className={cn("flex h-4 w-full items-center", className)}
			{...props}
		>
			<ProgressTrack className="relative h-full w-full overflow-hidden rounded-full bg-muted">
				<ProgressIndicator className="h-full bg-primary transition-[width] duration-300 ease-out motion-reduce:transition-none" />
			</ProgressTrack>
		</ProgressRoot>
	);
}

export { Progress };
