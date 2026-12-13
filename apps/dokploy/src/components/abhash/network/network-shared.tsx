import { formatDistanceToNow } from "date-fns";
import { Ban } from "lucide-react";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { toast } from "sonner";
import { EmptyState } from "~/components/shared/layout";
import { cn } from "~/lib/utils";
import type { RouterOutputs } from "~/utils/api";

export type Overview = NonNullable<RouterOutputs["secureNetwork"]["overview"]>;
export type DiffRow = RouterOutputs["secureNetwork"]["compareVersions"][number];

export const fail = (error: { message: string }) => toast.error(error.message);

/**
 * The network the Network page shows, when it isn't the preferred one.
 * Unset with one network, so every request is exactly what it was.
 */
export const NetworkScope = createContext<string | undefined>(undefined);

/** The input for the page's queries: the network, or nothing at all. */
export const useNetworkScope = () => {
	const providerId = useContext(NetworkScope);
	return useMemo(() => (providerId ? { providerId } : undefined), [providerId]);
};

type ScopedMutation<TInput, TOptions> = {
	mutate: (input: TInput, options?: TOptions) => void;
	mutateAsync: (input: TInput, options?: TOptions) => Promise<unknown>;
};

/** A mutation of the Network page that acts on the network shown. */
export const useScopedMutation = <
	TInput extends object,
	TOptions,
	TMutation extends ScopedMutation<TInput, TOptions>,
>(
	mutation: TMutation & ScopedMutation<TInput, TOptions>,
): TMutation => {
	const scope = useNetworkScope();
	if (!scope) return mutation;
	return {
		...mutation,
		mutate: (input: TInput, options?: TOptions) =>
			mutation.mutate({ ...input, ...scope }, options),
		mutateAsync: (input: TInput, options?: TOptions) =>
			mutation.mutateAsync({ ...input, ...scope }, options),
	};
};

export const ago = (value: string | Date) =>
	formatDistanceToNow(new Date(value), { addSuffix: true });

export const SOURCE_LABEL: Record<string, string> = {
	dokploy: "Dokploy",
	provider: "Provider dashboard",
	repo: "Repository",
};

export const KIND_NAME: Record<string, string> = {
	netbird: "NetBird",
	tailscale: "Tailscale",
	headscale: "Headscale",
};

export const NotOffered = ({ what, kind }: { what: string; kind: string }) => (
	<EmptyState
		icon={Ban}
		title={`${KIND_NAME[kind] ?? kind} doesn't offer ${what}`}
		description="Its API, or the version you run, has no endpoint for this. Dokploy shows it once the provider does."
		hints={[
			"Update the provider to its latest release",
			"Then reload this page",
		]}
	/>
);

/** Highlights `query` inside `text`, case-insensitive. */
export const Highlight = ({ text, query }: { text: string; query: string }) => {
	if (!query) return <>{text}</>;
	const index = text.toLowerCase().indexOf(query.toLowerCase());
	if (index === -1) return <>{text}</>;
	return (
		<>
			{text.slice(0, index)}
			<mark className="rounded-sm bg-amber-300/40 px-0.5 text-foreground dark:bg-amber-400/25">
				{text.slice(index, index + query.length)}
			</mark>
			{text.slice(index + query.length)}
		</>
	);
};

export const Chip = ({
	children,
	tone,
}: {
	children: ReactNode;
	tone?: "dokploy" | "muted";
}) => (
	<span
		className={cn(
			"inline-flex h-5 max-w-full items-center truncate rounded-md border border-border/70 bg-muted/40 px-1.5 font-mono text-[11px] text-muted-foreground",
			tone === "dokploy" && "border-primary/30 bg-primary/10 text-foreground",
		)}
	>
		{children}
	</span>
);

/**
 * A unified diff with unchanged runs folded down to three lines of context,
 * so a one-line change in a long file stays readable.
 */
export const DiffView = ({
	rows,
	empty = "No difference",
}: {
	rows: DiffRow[];
	empty?: string;
}) => {
	if (!rows.some((row) => row.kind !== "same")) {
		return <p className="text-sm text-muted-foreground">{empty}</p>;
	}
	const keep = rows.map((_row, index) =>
		rows
			.slice(Math.max(0, index - 3), index + 4)
			.some((near) => near.kind !== "same"),
	);
	const out: ReactNode[] = [];
	let skipped = 0;
	rows.forEach((row, index) => {
		if (!keep[index]) {
			skipped++;
			return;
		}
		if (skipped) {
			out.push(
				<div
					key={`skip-${index}`}
					className="px-3 py-0.5 text-[11px] text-muted-foreground/80 select-none"
				>
					{skipped} unchanged line{skipped === 1 ? "" : "s"}
				</div>,
			);
			skipped = 0;
		}
		out.push(
			<div
				key={index}
				className={cn(
					"flex gap-3 px-3 whitespace-pre",
					row.kind === "add" &&
						"bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
					row.kind === "del" && "bg-red-500/10 text-red-700 dark:text-red-300",
				)}
			>
				<span className="w-8 shrink-0 text-right text-muted-foreground/70 tabular-nums select-none">
					{row.line}
				</span>
				<span className="w-3 shrink-0 select-none">
					{row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}
				</span>
				<span className="min-w-0">{row.text || " "}</span>
			</div>,
		);
	});
	if (skipped) {
		out.push(
			<div
				key="skip-end"
				className="px-3 py-0.5 text-[11px] text-muted-foreground/80 select-none"
			>
				{skipped} unchanged line{skipped === 1 ? "" : "s"}
			</div>,
		);
	}
	return (
		<div className="max-h-[28rem] overflow-auto rounded-lg border border-border/70 bg-muted/20 py-1 font-mono text-xs leading-5">
			{out}
		</div>
	);
};
