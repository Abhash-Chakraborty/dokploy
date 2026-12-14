import { isMap, isScalar, isSeq, parseDocument } from "yaml";

/** A job as the workflow file declares it. */
export type WorkflowJobSpec = {
	key: string;
	name: string | null;
	needs: string[];
};

export type GraphJob = {
	id: string;
	name: string | null;
	createdAt: Date | string;
	startedAt: Date | string | null;
	completedAt: Date | string | null;
};

export type RunGraph = {
	/** Job ids per column, left to right. */
	columns: string[][];
	edges: { from: string; to: string }[];
	/** Where the edges came from: the workflow's `needs`, or job timing. */
	source: "needs" | "timing";
};

/** Jobs and their `needs` from a workflow file; empty when it can't be read. */
export const parseWorkflowJobs = (text: string): WorkflowJobSpec[] => {
	try {
		const doc = parseDocument(text);
		const jobs = doc.get("jobs");
		if (!isMap(jobs)) return [];
		return jobs.items.flatMap((item) => {
			const key = isScalar(item.key) ? String(item.key.value) : null;
			if (!key || !isMap(item.value)) return [];
			const name = item.value.get("name");
			const needs = item.value.get("needs");
			return [
				{
					key,
					name: typeof name === "string" ? name : null,
					needs: isSeq(needs)
						? needs.items.flatMap((n) => (isScalar(n) ? [String(n.value)] : []))
						: typeof needs === "string"
							? [needs]
							: [],
				},
			];
		});
	} catch {
		return [];
	}
};

const escapeRegex = (text: string) =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a job GitHub reported is this spec: by name, by key, with a
 * matrix suffix ("test (20, ubuntu)"), with `${{ }}` in the name, or as a
 * job of a called workflow ("deploy / migrate").
 */
export const jobMatchesSpec = (jobName: string, spec: WorkflowJobSpec) => {
	const label = spec.name ?? spec.key;
	const pattern = label.includes("${{")
		? label
				.split(/\$\{\{.*?\}\}/)
				.map(escapeRegex)
				.join(".*")
		: escapeRegex(label);
	return new RegExp(`^(?:${pattern})(?: \\(.*\\))?(?: / .*)?$`).test(jobName);
};

const time = (value: Date | string | null) =>
	value === null ? null : new Date(value).getTime();

/**
 * Lays a run's jobs out left to right. With the workflow's jobs, a job sits
 * one column right of the furthest job it needs. Without them, a job that
 * was only created after another finished is taken to need it.
 */
export const buildRunGraph = (
	jobs: GraphJob[],
	specs: WorkflowJobSpec[] | null,
): RunGraph => {
	const edges: { from: string; to: string }[] = [];
	const specOf = new Map<string, WorkflowJobSpec>();
	if (specs && specs.length > 0)
		for (const job of jobs) {
			const spec = specs.find((s) => job.name && jobMatchesSpec(job.name, s));
			if (spec) specOf.set(job.id, spec);
		}
	const useNeeds = specOf.size > 0 && specOf.size === jobs.length;
	if (useNeeds) {
		for (const job of jobs) {
			const spec = specOf.get(job.id);
			for (const need of spec?.needs ?? [])
				for (const other of jobs)
					if (specOf.get(other.id)?.key === need)
						edges.push({ from: other.id, to: job.id });
		}
	} else {
		// GitHub creates a job once its needs are done, so a job created after
		// another finished most likely waited for it. Only the latest such
		// layer counts, which keeps the graph to direct links.
		const done = jobs.filter((j) => time(j.completedAt) !== null);
		for (const job of jobs) {
			const created = time(job.createdAt) ?? 0;
			const before = done.filter(
				(d) => d.id !== job.id && (time(d.completedAt) ?? 0) <= created + 2000,
			);
			const latest = Math.max(...before.map((d) => time(d.completedAt) ?? 0));
			for (const d of before)
				if ((time(d.completedAt) ?? 0) >= latest - 60_000)
					edges.push({ from: d.id, to: job.id });
		}
	}
	const column = new Map<string, number>();
	const depth = (id: string, seen = new Set<string>()): number => {
		const known = column.get(id);
		if (known !== undefined) return known;
		if (seen.has(id)) return 0;
		seen.add(id);
		const parents = edges.filter((e) => e.to === id);
		const value =
			parents.length === 0
				? 0
				: 1 + Math.max(...parents.map((e) => depth(e.from, seen)));
		column.set(id, value);
		return value;
	};
	const columns: string[][] = [];
	for (const job of jobs) {
		const c = depth(job.id);
		columns[c] = [...(columns[c] ?? []), job.id];
	}
	return {
		columns: columns.filter((c) => c && c.length > 0),
		edges,
		source: useNeeds ? "needs" : "timing",
	};
};
