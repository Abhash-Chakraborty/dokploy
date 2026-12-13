import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import { wantsDokployRunner } from "./decide";

export type JobPlatform = "linux" | "android" | "macos" | "windows" | "unknown";

export type WorkflowJobPlacement = {
	path: string;
	jobId: string;
	name: string | null;
	line: number;
	/** runs-on as written, or a short description when it isn't plain labels. */
	runsOn: string;
	/** Where the job runs now. */
	where: "github" | "dokploy" | "self-hosted" | "unknown";
	platform: JobPlatform;
	/** Whether one pull request can move it to Dokploy runners today. */
	movable: boolean;
	reason: string;
	/** The runs-on labels after the move, when movable. */
	target: string[] | null;
};

export type MoveCapabilities = {
	/** Some CI server exposes /dev/kvm on Linux x64. */
	android: boolean;
	/** A Mac is added as a CI host. */
	macos: boolean;
};

const DOKPLOY = ["self-hosted", "dokploy"];

const ANDROID_ACTIONS = [
	/^reactivecircus\/android-emulator-runner@/i,
	/^malinskiy\/action-android\/emulator-run-cmd@/i,
];

const sizeFor = (cores: number): string =>
	cores <= 2 ? "dokploy-2cpu" : cores <= 4 ? "dokploy-4cpu" : "dokploy-8cpu";

/** What a GitHub-hosted label needs from a Dokploy runner. */
export const hostedLabelTarget = (
	label: string,
): { platform: JobPlatform; extra: string[] } | null => {
	const lower = label.toLowerCase();
	if (/^windows-/.test(lower)) return { platform: "windows", extra: [] };
	if (/^macos-/.test(lower)) return { platform: "macos", extra: [] };
	const ubuntu = /^ubuntu-(latest|\d{2}\.\d{2})(.*)$/.exec(lower);
	if (!ubuntu) return null;
	const rest = ubuntu[2] ?? "";
	const extra: string[] = [];
	if (/(^|-)arm(64)?($|-)/.test(rest)) extra.push("dokploy-arm");
	const cores = /(\d+)[-_]?cores?/.exec(rest);
	if (cores?.[1]) extra.push(sizeFor(Number(cores[1])));
	const leftover = rest
		.replace(/(^|-)arm(64)?(?=$|-)/, "")
		.replace(/-?\d+[-_]?cores?/, "");
	if (leftover) return null;
	return { platform: "linux", extra };
};

const flowList = (labels: string[]) => `[${labels.join(", ")}]`;

const plainLabels = (node: unknown): string[] | null => {
	if (isScalar(node) && typeof node.value === "string") return [node.value];
	if (isSeq(node)) {
		const out: string[] = [];
		for (const item of node.items) {
			if (!isScalar(item) || typeof item.value !== "string") return null;
			out.push(item.value);
		}
		return out;
	}
	return null;
};

const usesAndroidEmulator = (job: unknown): boolean => {
	if (!isMap(job)) return false;
	const steps = job.get("steps", true);
	if (!isSeq(steps)) return false;
	return steps.items.some((step) => {
		if (!isMap(step)) return false;
		const uses = step.get("uses");
		return (
			typeof uses === "string" && ANDROID_ACTIONS.some((re) => re.test(uses))
		);
	});
};

const matrixValues = (job: unknown, key: string): string[] | null => {
	if (!isMap(job)) return null;
	const strategy = job.get("strategy", true);
	const matrix = isMap(strategy) ? strategy.get("matrix", true) : null;
	const list = isMap(matrix) ? matrix.get(key, true) : null;
	return plainLabels(list);
};

const classifyLabels = (
	labels: string[],
	android: boolean,
	caps: MoveCapabilities,
): Omit<
	WorkflowJobPlacement,
	"path" | "jobId" | "name" | "line" | "runsOn"
> => {
	if (wantsDokployRunner(labels))
		return {
			where: "dokploy",
			platform: labels.some((l) => /macos/i.test(l))
				? "macos"
				: labels.some((l) => /android/i.test(l))
					? "android"
					: "linux",
			movable: false,
			reason: "Already runs on Dokploy runners",
			target: null,
		};
	if (labels.some((l) => l.toLowerCase() === "self-hosted"))
		return {
			where: "self-hosted",
			platform: "unknown",
			movable: false,
			reason:
				"Runs on another self-hosted runner. Change it by hand if Dokploy should take it.",
			target: null,
		};
	const [label] = labels;
	const hosted = labels.length === 1 && label ? hostedLabelTarget(label) : null;
	if (!hosted)
		return {
			where: "unknown",
			platform: "unknown",
			movable: false,
			reason:
				"A custom or larger-runner label; it isn't clear what this job needs",
			target: null,
		};
	if (hosted.platform === "windows")
		return {
			where: "github",
			platform: "windows",
			movable: false,
			reason: "Windows jobs stay on GitHub: Dokploy runs Linux and macOS jobs",
			target: null,
		};
	if (hosted.platform === "macos")
		return caps.macos
			? {
					where: "github",
					platform: "macos",
					movable: true,
					reason: "Moves to your Mac",
					target: [...DOKPLOY, "dokploy-macos"],
				}
			: {
					where: "github",
					platform: "macos",
					movable: false,
					reason: "Needs macOS: add a Mac under CI runners first",
					target: null,
				};
	if (android)
		return caps.android
			? {
					where: "github",
					platform: "android",
					movable: true,
					reason: "Runs the Android emulator; moves to a server with KVM",
					target: [...DOKPLOY, "dokploy-android"],
				}
			: {
					where: "github",
					platform: "android",
					movable: false,
					reason:
						"Runs the Android emulator, which needs a Linux x64 CI server with /dev/kvm",
					target: null,
				};
	return {
		where: "github",
		platform: "linux",
		movable: true,
		reason: hosted.extra.length
			? `Moves to a Dokploy runner with ${hosted.extra.join(" and ")}`
			: "Moves to a Dokploy runner",
		target: [...DOKPLOY, ...hosted.extra],
	};
};

/**
 * Every job in a workflow file, where it runs now and whether it can move
 * to Dokploy runners. Pure: the caller reads the file.
 */
export const classifyWorkflow = (
	path: string,
	text: string,
	caps: MoveCapabilities,
): WorkflowJobPlacement[] => {
	const lines = new LineCounter();
	const doc = parseDocument(text, { lineCounter: lines, uniqueKeys: false });
	if (doc.errors.length > 0 || !isMap(doc.contents)) return [];
	const jobs = doc.contents.get("jobs", true);
	if (!isMap(jobs)) return [];
	const out: WorkflowJobPlacement[] = [];
	for (const pair of jobs.items) {
		if (!isScalar(pair.key)) continue;
		const jobId = String(pair.key.value);
		const job = pair.value;
		const name = isMap(job) ? job.get("name") : null;
		const line = lines.linePos(pair.key.range?.[0] ?? 0).line;
		const base = {
			path,
			jobId,
			name: typeof name === "string" ? name : null,
			line,
		};
		const runsOn = isMap(job) ? job.get("runs-on", true) : null;
		if (!runsOn) {
			const calls = isMap(job) ? job.get("uses") : null;
			out.push({
				...base,
				runsOn: typeof calls === "string" ? `calls ${calls}` : "not set",
				where: "unknown",
				platform: "unknown",
				movable: false,
				reason:
					typeof calls === "string"
						? "Calls a reusable workflow; move the jobs in that file"
						: "Has no runs-on",
				target: null,
			});
			continue;
		}
		const labels = plainLabels(runsOn);
		const android = usesAndroidEmulator(job);
		if (labels?.some((l) => l.includes("${{"))) {
			const key = /\$\{\{\s*matrix\.([\w-]+)\s*\}\}/.exec(
				labels.join(" "),
			)?.[1];
			const values = key ? matrixValues(job, key) : null;
			const kinds = values
				? [
						...new Set(
							values.map(
								(v) => classifyLabels([v], android, caps).platform as string,
							),
						),
					]
				: [];
			out.push({
				...base,
				runsOn: values ? `matrix: ${values.join(", ")}` : labels.join(", "),
				where: values ? "github" : "unknown",
				platform: kinds.length === 1 ? (kinds[0] as JobPlatform) : "unknown",
				movable: false,
				reason: values
					? "Picks its runner from a matrix; change the matrix values by hand"
					: "runs-on is an expression Dokploy can't work out",
				target: null,
			});
			continue;
		}
		if (!labels) {
			const group = isMap(runsOn) ? runsOn.get("group") : null;
			const inner = isMap(runsOn)
				? plainLabels(runsOn.get("labels", true))
				: null;
			const cls = inner
				? classifyLabels(inner, android, caps)
				: {
						where: "unknown" as const,
						platform: "unknown" as const,
						movable: false,
						reason: "Runs in a runner group; it isn't clear what it needs",
						target: null,
					};
			out.push({
				...base,
				runsOn: [
					typeof group === "string" ? `group ${group}` : null,
					inner?.join(", "),
				]
					.filter(Boolean)
					.join(", "),
				...cls,
				movable: cls.movable && !group,
				target: cls.movable && !group ? cls.target : null,
				reason: group
					? "Runs in a GitHub runner group; change it by hand"
					: cls.reason,
			});
			continue;
		}
		out.push({
			...base,
			runsOn: labels.join(", "),
			...classifyLabels(labels, android, caps),
		});
	}
	return out;
};

/**
 * Rewrites runs-on of the given jobs and leaves every other byte of the
 * file as it was. Edits go by source offsets from the YAML parser, from the
 * end of the file backwards so earlier offsets stay valid.
 */
export const rewriteRunsOn = (
	text: string,
	changes: { jobId: string; labels: string[] }[],
): string => {
	const doc = parseDocument(text, { uniqueKeys: false });
	if (doc.errors.length > 0 || !isMap(doc.contents))
		throw new Error("The workflow file isn't valid YAML");
	const jobs = doc.contents.get("jobs", true);
	if (!isMap(jobs)) throw new Error("The workflow file has no jobs");
	const edits: { start: number; end: number; text: string }[] = [];
	for (const change of changes) {
		const pair = jobs.items.find(
			(p) => isScalar(p.key) && String(p.key.value) === change.jobId,
		);
		const job = pair?.value;
		const entry = isMap(job)
			? job.items.find((p) => isScalar(p.key) && p.key.value === "runs-on")
			: undefined;
		const keyEnd = isScalar(entry?.key) ? entry.key.range?.[1] : undefined;
		const valueEnd = (entry?.value as { range?: number[] } | null)?.range?.[1];
		if (keyEnd === undefined || valueEnd === undefined)
			throw new Error(`Job ${change.jobId} has no runs-on to change`);
		const colon = text.indexOf(":", keyEnd);
		const old = text.slice(colon + 1, valueEnd);
		const trailing = /\r?\n[ \t]*$/.exec(old)?.[0] ?? "";
		edits.push({
			start: colon + 1,
			end: valueEnd,
			text: ` ${flowList(change.labels)}${trailing}`,
		});
	}
	edits.sort((a, b) => b.start - a.start);
	let out = text;
	for (const edit of edits)
		out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
	return out;
};

/** Short counts for a repository's jobs, for the CI page. */
export const summarizePlacements = (jobs: WorkflowJobPlacement[]) => ({
	jobs: jobs.length,
	onGithub: jobs.filter((j) => j.where === "github").length,
	onDokploy: jobs.filter((j) => j.where === "dokploy").length,
	movable: jobs.filter((j) => j.movable).length,
});
