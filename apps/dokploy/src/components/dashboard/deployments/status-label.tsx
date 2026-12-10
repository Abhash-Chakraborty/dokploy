import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { cn } from "~/lib/utils";

const dotClass: Record<string, string> = {
	done: "bg-status-running",
	completed: "bg-status-running",
	running: "bg-status-deploying",
	active: "bg-status-deploying",
	error: "bg-status-failed",
	failed: "bg-status-failed",
	delayed: "bg-status-restarting",
};

export function StatusLabel({
	status,
	className,
}: {
	status: string;
	className?: string;
}) {
	const label = status.charAt(0).toUpperCase() + status.slice(1);
	return (
		<span
			className={cn(
				"inline-flex items-center gap-1.5 whitespace-nowrap text-[13px]",
				className,
			)}
		>
			<span
				className={cn(
					"size-1.5 shrink-0 rounded-full",
					dotClass[status] ?? "bg-status-stopped",
				)}
				aria-hidden
			/>
			{label}
		</span>
	);
}

export type SortableColumn = {
	getIsSorted: () => false | "asc" | "desc";
	toggleSorting: (desc?: boolean) => void;
};

export function SortHeader({
	column,
	label,
	align = "left",
}: {
	column: SortableColumn;
	label: string;
	align?: "left" | "right";
}) {
	const sorted = column.getIsSorted();
	const Icon =
		sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown;
	return (
		<button
			type="button"
			onClick={() => column.toggleSorting(sorted === "asc")}
			className={cn(
				"inline-flex items-center gap-1 rounded-sm text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60",
				align === "right" && "flex-row-reverse",
				sorted && "text-foreground",
			)}
		>
			{label}
			<Icon className={cn("size-3", !sorted && "opacity-50")} aria-hidden />
		</button>
	);
}
