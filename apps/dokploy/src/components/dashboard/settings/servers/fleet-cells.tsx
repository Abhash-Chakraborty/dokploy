import { TriangleAlert } from "lucide-react";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

/** Megabytes to the largest sensible unit — 5927 reads better as 5.8 GB. */
export const formatMb = (mb: number) =>
	mb >= 1024 * 1024
		? `${(mb / 1024 / 1024).toFixed(1)} TB`
		: mb >= 1024
			? `${(mb / 1024).toFixed(1)} GB`
			: `${Math.round(mb)} MB`;

/** Headroom colouring: green under 70%, amber to 90%, red beyond. */
export const usageTone = (percent?: number) => {
	if (percent === undefined) return "text-muted-foreground";
	if (percent >= 90) return "text-red-500";
	if (percent >= 70) return "text-amber-500";
	return "text-emerald-500";
};

export const Usage = ({ percent }: { percent?: number }) =>
	percent === undefined ? (
		<span className="text-muted-foreground">—</span>
	) : (
		<span className={cn("tabular-nums font-medium", usageTone(percent))}>
			{Math.round(percent)}%
		</span>
	);

/** Shared hosting has no meaningful percentages, only the account's own figures. */
export const HostingFigure = ({
	mb,
	suffix,
	hint,
}: {
	mb?: number;
	suffix: string;
	hint: string;
}) =>
	mb === undefined ? (
		<span className="text-muted-foreground">—</span>
	) : (
		<span className="tabular-nums whitespace-nowrap" title={hint}>
			{formatMb(mb)} <span className="text-muted-foreground">{suffix}</span>
		</span>
	);

/** Patching runs from the same list: select the servers and pick Patch. */
export const DriftWarning = ({
	what,
	versions,
}: {
	what: string;
	versions: string[];
}) => (
	<Tooltip>
		<TooltipTrigger asChild>
			<button
				type="button"
				aria-label={`${what} versions differ across the fleet`}
			>
				<TriangleAlert className="size-3.5 text-amber-500" />
			</button>
		</TooltipTrigger>
		<TooltipContent>
			<p>Fleet runs {versions.join(", ")}</p>
			<p className="text-muted-foreground">Select the servers and patch them</p>
		</TooltipContent>
	</Tooltip>
);

/** Load average over the last minute, per core: 1.0 means every core is busy. */
export const LoadCell = ({
	perCore,
	cores,
}: {
	perCore?: number;
	cores?: number;
}) =>
	perCore === undefined ? (
		<span className="text-muted-foreground">—</span>
	) : (
		<span
			className={cn(
				"tabular-nums font-medium",
				usageTone(Math.min(perCore, 2) * 70),
			)}
			title={
				cores
					? `${(perCore * cores).toFixed(2)} over ${cores} cores`
					: undefined
			}
		>
			{perCore.toFixed(2)}
		</span>
	);
