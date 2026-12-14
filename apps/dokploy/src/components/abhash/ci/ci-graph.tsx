import { useLayoutEffect, useRef, useState } from "react";
import { CiStatusIcon, Elapsed, outcomeOf } from "~/components/abhash/ci/ci-ui";
import { cn } from "~/lib/utils";

export type GraphNode = {
	id: string;
	jobName: string | null;
	status: string;
	conclusion: string | null;
	startedAt: Date | string | null;
	completedAt: Date | string | null;
	durationSeconds: number | null;
	steps: { status: string; conclusion: string | null }[];
};

type Line = { key: string; d: string; done: boolean };

/**
 * Jobs left to right in the order `needs` runs them. Nodes are plain
 * buttons in CSS columns; the links are one SVG laid over them, measured
 * from the nodes so wrapping and resizing keep them attached.
 */
export const CiRunGraph = ({
	columns,
	edges,
	jobs,
	selected,
	onSelect,
}: {
	columns: string[][];
	edges: { from: string; to: string }[];
	jobs: GraphNode[];
	selected: string | null;
	onSelect: (id: string) => void;
}) => {
	const box = useRef<HTMLDivElement>(null);
	const nodes = useRef(new Map<string, HTMLButtonElement>());
	const [lines, setLines] = useState<Line[]>([]);
	const byId = new Map(jobs.map((j) => [j.id, j]));

	useLayoutEffect(() => {
		const root = box.current;
		if (!root) return;
		const measure = () => {
			const origin = root.getBoundingClientRect();
			const next: Line[] = [];
			for (const edge of edges) {
				const a = nodes.current.get(edge.from)?.getBoundingClientRect();
				const b = nodes.current.get(edge.to)?.getBoundingClientRect();
				if (!a || !b) continue;
				const x1 = a.right - origin.left + root.scrollLeft;
				const y1 = a.top + a.height / 2 - origin.top;
				const x2 = b.left - origin.left + root.scrollLeft;
				const y2 = b.top + b.height / 2 - origin.top;
				const mid = (x1 + x2) / 2;
				next.push({
					key: `${edge.from}-${edge.to}`,
					d: `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`,
					done: byId.get(edge.from)?.status === "completed",
				});
			}
			setLines(next);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(root);
		return () => observer.disconnect();
		// byId is rebuilt each render; the edges and job states drive it.
	}, [edges, jobs]);

	return (
		<div ref={box} className="relative overflow-x-auto pb-1">
			<svg
				className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
				aria-hidden
			>
				{lines.map((l) => (
					<path
						key={l.key}
						d={l.d}
						fill="none"
						strokeWidth={1.5}
						className={cn(
							"stroke-border",
							l.done && "stroke-muted-foreground/50",
						)}
					/>
				))}
			</svg>
			<div className="relative flex w-max min-w-full items-center gap-10">
				{columns.map((column, i) => (
					<div
						key={column.join()}
						className="flex flex-col gap-2.5"
						data-column={i}
					>
						{column.map((id) => {
							const job = byId.get(id);
							if (!job) return null;
							const outcome = outcomeOf(job);
							const done = job.steps.filter(
								(s) => s.status === "completed",
							).length;
							return (
								<button
									key={id}
									type="button"
									ref={(el) => {
										if (el) nodes.current.set(id, el);
										else nodes.current.delete(id);
									}}
									onClick={() => onSelect(id)}
									aria-pressed={selected === id}
									className={cn(
										"flex w-52 items-center gap-2.5 rounded-lg border border-border/70 bg-background px-3 py-2 text-left text-sm transition-colors hover:border-foreground/30",
										selected === id &&
											"border-foreground/40 ring-1 ring-foreground/15",
										outcome === "failed" && "border-status-failed/50",
									)}
								>
									<CiStatusIcon outcome={outcome} />
									<span className="flex min-w-0 flex-1 flex-col">
										<span className="truncate font-medium">
											{job.jobName ?? "job"}
										</span>
										<span className="text-xs text-muted-foreground tabular-nums">
											{outcome === "queued" ? (
												"waiting"
											) : (
												<Elapsed
													from={job.startedAt}
													to={job.completedAt}
													seconds={job.durationSeconds}
												/>
											)}
											{job.steps.length > 0 &&
												outcome === "running" &&
												` · ${done}/${job.steps.length}`}
										</span>
									</span>
								</button>
							);
						})}
					</div>
				))}
			</div>
		</div>
	);
};
