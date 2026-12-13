import { cn } from "~/lib/utils";

export const SCAN_POLL_MS = 3_000;

type ScanQuery = {
	state: { data?: { scanning?: boolean } | null | undefined };
};

/**
 * `refetchInterval` for a Docker read that answers before its scan is done:
 * poll while the server says a scan is running, stop once it has the result.
 */
export const pollWhileScanning = (query: ScanQuery): number | false =>
	query.state.data?.scanning ? SCAN_POLL_MS : false;

/** No numbers yet and a scan on its way: show the skeletons, not an empty state. */
export const awaitingFirstScan = (query: {
	isPending: boolean;
	data?: { data: unknown; scanning: boolean } | null;
}) => query.isPending || (!!query.data?.scanning && query.data.data === null);

/** A small "Updating…" next to numbers that a background scan is refreshing. */
export const ScanStatus = ({
	scanning,
	className,
}: {
	scanning: boolean | undefined;
	className?: string;
}) =>
	scanning ? (
		<span
			role="status"
			className={cn(
				"inline-flex shrink-0 items-center gap-1.5 text-xs font-normal text-muted-foreground",
				className,
			)}
		>
			<span
				aria-hidden
				className="size-1.5 rounded-full bg-sky-500 motion-safe:animate-pulse"
			/>
			Updating…
		</span>
	) : null;
