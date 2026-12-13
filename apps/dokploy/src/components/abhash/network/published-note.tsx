import { Network } from "lucide-react";
import { api } from "~/utils/api";

/** "Also published by NetBird: …" under a service's domains, when its reverse proxy serves this service. */
export const PublishedByNetbird = ({
	serviceId,
	type,
}: {
	serviceId: string;
	type: "application" | "compose";
}) => {
	const { data } = api.previews.published.useQuery(
		{ serviceId, type },
		{ enabled: !!serviceId, staleTime: 60_000, retry: false },
	);
	if (!data?.length) return null;
	return (
		<p className="t-tile-enter flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/70 bg-card/40 px-3 py-2 text-[13px] text-muted-foreground">
			<Network className="size-4 shrink-0 text-sky-500" aria-hidden />
			<span>Also published by NetBird:</span>
			{data.map((entry, index) => (
				<span key={entry.domain} className="inline-flex min-w-0 items-center">
					<a
						href={entry.url}
						target="_blank"
						rel="noreferrer"
						title={`NetBird forwards it to ${entry.target}${entry.gated ? ", after sign-in" : ""}${entry.private ? ", inside the mesh only" : ""}`}
						className="truncate font-mono text-[12px] text-foreground underline-offset-2 hover:underline focus-visible:underline"
					>
						{entry.domain}
					</a>
					{index < data.length - 1 && <span aria-hidden>,</span>}
				</span>
			))}
		</p>
	);
};
