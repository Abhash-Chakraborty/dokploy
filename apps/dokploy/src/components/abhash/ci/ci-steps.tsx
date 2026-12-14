import { ChevronRight, CircleMinus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	CiLogViewer,
	type LogLine,
} from "~/components/abhash/ci/ci-log-viewer";
import {
	CiStatusIcon,
	Elapsed,
	stepOutcome,
} from "~/components/abhash/ci/ci-ui";
import { cn } from "~/lib/utils";

export type StepRow = {
	number: number;
	name: string;
	status: string;
	conclusion: string | null;
	startedAt: string | null;
	completedAt: string | null;
};

export type StepSection = {
	number: number;
	name: string;
	from: number;
	to: number;
};

/** Asks the list to open a step and show a line, e.g. from the failure card. */
export type StepFocus = { step: number; line: number | null; at: number };

/**
 * A job's steps, each folding open to its own part of the log. The failed
 * step opens on its first error; a running step shows the live log.
 */
export const CiJobSteps = ({
	steps,
	sections,
	lines,
	liveLines,
	isLoading,
	logState,
	logError,
	errorLine,
	failedStep,
	focus,
	fileName,
}: {
	steps: StepRow[];
	sections: StepSection[];
	lines: LogLine[] | undefined;
	liveLines?: LogLine[];
	isLoading: boolean;
	logState: string;
	logError?: string | null;
	errorLine?: number | null;
	failedStep?: string | null;
	focus?: StepFocus | null;
	fileName: string;
}) => {
	const failed =
		steps.find((s) => s.name === failedStep && s.conclusion !== "success") ??
		steps.find(
			(s) => s.conclusion === "failure" || s.conclusion === "timed_out",
		);
	const running = steps.find((s) => s.status === "in_progress");
	const [open, setOpen] = useState<Set<number>>(new Set());
	const touched = useRef(false);
	const rows = useRef(new Map<number, HTMLLIElement>());

	// Open the step worth reading until the person picks their own.
	const preferred = failed?.number ?? running?.number ?? null;
	useEffect(() => {
		if (touched.current || preferred === null) return;
		setOpen(new Set([preferred]));
	}, [preferred]);

	const [focusLine, setFocusLine] = useState<number | null>(null);
	useEffect(() => {
		if (!focus) return;
		touched.current = true;
		setOpen((prev) => new Set(prev).add(focus.step));
		setFocusLine(focus.line);
		requestAnimationFrame(() =>
			rows.current
				.get(focus.step)
				?.scrollIntoView({ behavior: "smooth", block: "start" }),
		);
	}, [focus]);

	const sectionOf = useMemo(
		() => new Map(sections.map((s) => [s.number, s])),
		[sections],
	);
	const toggle = (n: number) => {
		touched.current = true;
		setOpen((prev) => {
			const next = new Set(prev);
			if (next.has(n)) next.delete(n);
			else next.add(n);
			return next;
		});
	};

	if (steps.length === 0)
		return (
			<p className="text-[13px] text-muted-foreground">
				Steps appear once the job starts.
			</p>
		);

	return (
		<ol className="flex flex-col divide-y divide-border/50 rounded-lg border border-border/60">
			{steps.map((step) => {
				const outcome = stepOutcome(step);
				const skipped = outcome === "skipped";
				const isOpen = open.has(step.number);
				const section = sectionOf.get(step.number);
				const live = step.status === "in_progress" && liveLines;
				const own =
					section && lines
						? lines.filter((l) => l.n >= section.from && l.n <= section.to)
						: undefined;
				const target =
					focusLine &&
					section &&
					focusLine >= section.from &&
					focusLine <= section.to
						? focusLine
						: step.number === failed?.number && errorLine
							? errorLine
							: null;
				return (
					<li
						key={step.number}
						ref={(el) => {
							if (el) rows.current.set(step.number, el);
							else rows.current.delete(step.number);
						}}
						className="scroll-mt-20"
					>
						<button
							type="button"
							disabled={skipped}
							onClick={() => toggle(step.number)}
							aria-expanded={isOpen}
							className={cn(
								"flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] transition-colors hover:bg-muted/30 disabled:cursor-default disabled:hover:bg-transparent",
								isOpen && "bg-muted/20",
							)}
						>
							<ChevronRight
								className={cn(
									"size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
									isOpen && "rotate-90",
									skipped && "invisible",
								)}
								aria-hidden
							/>
							{skipped ? (
								<CircleMinus
									className="size-4 shrink-0 text-muted-foreground/60"
									aria-label="Skipped"
								/>
							) : (
								<CiStatusIcon outcome={outcome} />
							)}
							<span
								className={cn(
									"min-w-0 flex-1 truncate",
									skipped && "text-muted-foreground",
									outcome === "failed" && "font-medium text-status-failed",
								)}
								title={step.name}
							>
								{step.name}
							</span>
							<span className="shrink-0 text-muted-foreground">
								{skipped ? (
									"skipped"
								) : (
									<Elapsed from={step.startedAt} to={step.completedAt} />
								)}
							</span>
						</button>
						{isOpen && (
							<div className="border-t border-border/50 p-2">
								{live ? (
									<CiLogViewer
										lines={liveLines}
										isLoading={false}
										state="stored"
										fileName={fileName}
										follow
									/>
								) : (
									<CiLogViewer
										lines={own}
										isLoading={isLoading}
										state={
											logState === "stored" && own?.length === 0
												? "empty"
												: logState
										}
										error={logError}
										fileName={fileName.replace(
											/\.log$/,
											`-step${step.number}.log`,
										)}
										focusLine={target}
										compact
									/>
								)}
							</div>
						)}
					</li>
				);
			})}
		</ol>
	);
};
