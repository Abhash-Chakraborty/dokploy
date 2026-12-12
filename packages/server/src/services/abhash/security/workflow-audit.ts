import {
	isMap,
	isScalar,
	isSeq,
	LineCounter,
	type Node,
	parseDocument,
	type YAMLMap,
} from "yaml";
import type { Severity } from "./scanner";

export type WorkflowCheck =
	| "script-injection"
	| "untrusted-checkout"
	| "unpinned-action"
	| "write-all"
	| "no-permissions"
	| "secrets-in-env"
	| "pipe-to-shell"
	| "self-hosted-forks"
	| "unsecure-commands"
	| "artifact-poisoning"
	| "cache-poisoning"
	| "parse-error";

export type WorkflowFinding = {
	check: WorkflowCheck;
	severity: Severity;
	title: string;
	explanation: string;
	fix: string;
	line: number;
	job: string | null;
};

export type AuditContext = {
	/** Public repositories can get pull requests from anyone. */
	repoPublic: boolean;
	/** The repository's "Fork pull requests" switch in Dokploy's CI settings. */
	allowForks: boolean;
};

export const isWorkflowPath = (path: string) =>
	/^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path);

const UNTRUSTED =
	/github\.(?:head_ref|event\.(?:issue\.(?:title|body)|pull_request\.(?:title|body|head\.(?:ref|label|repo\.default_branch))|comment\.body|review\.body|review_comment\.body|discussion\.(?:title|body)|pages\.[^.\s]+\.page_name|commits\.[^.\s]+\.(?:message|author\.(?:email|name))|head_commit\.(?:message|author\.(?:email|name))|workflow_run\.(?:head_branch|head_commit\.(?:message|author\.(?:email|name))|display_title)|inputs\.[A-Za-z0-9_-]+))/;

const EXTERNAL_TRIGGERS = new Set([
	"pull_request",
	"pull_request_target",
	"issues",
	"issue_comment",
	"pull_request_review",
	"pull_request_review_comment",
	"discussion",
	"discussion_comment",
	"workflow_run",
	"fork",
	"watch",
]);

const PIPE_TO_SHELL =
	/\b(?:curl|wget)\b[^\n|;&]*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:ba|z|da|k)?sh\b/;

const SHA = /^[0-9a-f]{40}$/i;

const FIRST_PARTY_OWNERS = new Set(["actions", "github"]);

const get = (map: unknown, key: string): unknown =>
	isMap(map) ? (map as YAMLMap).get(key, true) : undefined;

const plain = (node: unknown): unknown =>
	node && typeof (node as { toJSON?: () => unknown }).toJSON === "function"
		? (node as { toJSON: () => unknown }).toJSON()
		: node;

const str = (node: unknown): string | null => {
	if (isScalar(node)) return node.value == null ? null : String(node.value);
	return typeof node === "string" ? node : null;
};

const triggersOf = (on: unknown): string[] => {
	const value = plain(on);
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.map(String);
	if (value && typeof value === "object") return Object.keys(value);
	return [];
};

const FIXES = {
	injection: `- name: Use the value through an environment variable
  env:
    TITLE: \${{ github.event.pull_request.title }}
  run: echo "$TITLE"`,
	checkout: `# Build untrusted code in a pull_request workflow with no secrets,
# and keep pull_request_target for labelling and comments only.
on: pull_request
permissions:
  contents: read`,
	pin: (action: string) => {
		const [name, ref] = action.split("@");
		return `uses: ${name}@<full 40-character commit SHA> # ${ref ?? "v1"}`;
	},
	writeAll: `permissions:
  contents: read
  # add only what a job needs, e.g. pull-requests: write`,
	noPermissions: `permissions:
  contents: read`,
	envSecret: `jobs:
  deploy:
    steps:
      - run: ./deploy.sh
        env:
          TOKEN: \${{ secrets.TOKEN }}`,
	pipe: `- run: |
    curl -fsSLo install.sh https://example.com/install.sh
    echo "<expected sha256>  install.sh" | sha256sum -c -
    sh install.sh`,
	forks: `Turn off "Fork pull requests" for this repository in Dokploy, or run
fork pull requests on GitHub-hosted runners:
runs-on: \${{ github.event.pull_request.head.repo.fork && 'ubuntu-latest' || 'self-hosted' }}`,
	unsecure: `# Remove ACTIONS_ALLOW_UNSECURE_COMMANDS and write to the files instead:
- run: echo "NAME=value" >> "$GITHUB_ENV"`,
	artifact: `- uses: actions/download-artifact@<sha>
  with:
    path: \${{ runner.temp }}/artifacts
# Treat the files as data: never run or source them, and check them first.`,
	cache: `# Don't restore or save caches in pull_request_target workflows;
# use a separate pull_request workflow for builds that need a cache.`,
};

type Ctx = {
	text: string;
	lines: LineCounter;
	findings: WorkflowFinding[];
	external: boolean;
	triggers: string[];
	context: AuditContext;
};

const lineOf = (ctx: Ctx, node: unknown, needle?: string): number => {
	const start = (node as Node | undefined)?.range?.[0];
	if (start === undefined) return 1;
	if (needle) {
		const at = ctx.text.indexOf(needle, start);
		if (at >= 0) return ctx.lines.linePos(at).line;
	}
	return ctx.lines.linePos(start).line;
};

const add = (ctx: Ctx, finding: WorkflowFinding) => {
	const duplicate = ctx.findings.some(
		(f) =>
			f.check === finding.check &&
			f.line === finding.line &&
			f.title === finding.title,
	);
	if (!duplicate) ctx.findings.push(finding);
};

const checkExpressions = (
	ctx: Ctx,
	node: unknown,
	job: string,
	where: "run" | "script",
) => {
	const value = str(node);
	if (!value) return;
	for (const expr of value.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
		const inner = expr[1] ?? "";
		const hit = inner.match(UNTRUSTED);
		if (!hit) continue;
		const isInput = hit[0].startsWith("github.event.inputs");
		add(ctx, {
			check: "script-injection",
			severity: isInput ? "medium" : ctx.external ? "critical" : "high",
			title: `${hit[0]} is pasted into a ${where === "run" ? "shell script" : "github-script"}`,
			explanation: `Whoever controls ${hit[0]} can run commands in this job, with its token and secrets. GitHub substitutes the text before the shell runs, so quoting doesn't help.`,
			fix: FIXES.injection.replace("github.event.pull_request.title", hit[0]),
			line: lineOf(ctx, node, expr[0]),
			job,
		});
	}
};

const checkEnv = (ctx: Ctx, env: unknown, job: string | null) => {
	if (!isMap(env)) return;
	for (const pair of env.items) {
		const key = str(pair.key);
		const value = str(pair.value) ?? "";
		if (
			key === "ACTIONS_ALLOW_UNSECURE_COMMANDS" &&
			/^(true|1|yes)$/i.test(value.trim())
		) {
			add(ctx, {
				check: "unsecure-commands",
				severity: "high",
				title: "ACTIONS_ALLOW_UNSECURE_COMMANDS is on",
				explanation:
					"This brings back set-env and add-path, which let anything printed to the log change the job's environment. Log output from an untrusted step can then run code.",
				fix: FIXES.unsecure,
				line: lineOf(ctx, pair.key),
				job,
			});
		}
	}
};

const checkUses = (ctx: Ctx, node: unknown, job: string) => {
	const uses = str(node);
	if (!uses || uses.startsWith("./")) return;
	if (uses.startsWith("docker://")) {
		if (!uses.includes("@sha256:"))
			add(ctx, {
				check: "unpinned-action",
				severity: "low",
				title: `${uses} is not pinned to a digest`,
				explanation:
					"The image behind a tag can change. Pin it with @sha256:<digest> so the job always runs the image you checked.",
				fix: `uses: ${uses.split(":").slice(0, 2).join(":")}@sha256:<digest>`,
				line: lineOf(ctx, node),
				job,
			});
		return;
	}
	const [action = "", ref = ""] = uses.split("@");
	if (SHA.test(ref)) return;
	const owner = action.split("/")[0]?.toLowerCase() ?? "";
	const firstParty = FIRST_PARTY_OWNERS.has(owner);
	add(ctx, {
		check: "unpinned-action",
		severity: firstParty ? "low" : "medium",
		title: `${uses} is not pinned to a commit`,
		explanation: firstParty
			? "GitHub's own actions are low risk, but a tag can still move. Pinning to a commit SHA makes the run repeatable."
			: "Whoever controls this action can move the tag to new code, and it runs with this job's token and secrets. A commit SHA can't be moved.",
		fix: FIXES.pin(uses),
		line: lineOf(ctx, node),
		job,
	});
};

const UNTRUSTED_REF =
	/github\.(?:event\.pull_request\.head\.(?:sha|ref)|head_ref|event\.workflow_run\.head_(?:sha|branch)|event\.workflow_run\.head_commit\.id)|refs\/pull\//;

const runsOnLabels = (runsOn: unknown): string[] => {
	const value = plain(runsOn);
	if (typeof value === "string") return [value.toLowerCase()];
	if (Array.isArray(value)) return value.map((v) => String(v).toLowerCase());
	if (value && typeof value === "object") {
		const labels = (value as { labels?: unknown }).labels;
		if (typeof labels === "string") return [labels.toLowerCase()];
		if (Array.isArray(labels))
			return labels.map((v) => String(v).toLowerCase());
	}
	return [];
};

/**
 * Checks one workflow file. Findings carry the line in the file, a plain
 * explanation and a fix. Pure: the caller fetches the file and the repo's
 * settings.
 */
export const auditWorkflow = (
	text: string,
	context: AuditContext,
): WorkflowFinding[] => {
	const lines = new LineCounter();
	const doc = parseDocument(text, { lineCounter: lines, uniqueKeys: false });
	if (doc.errors.length > 0) {
		const error = doc.errors[0];
		return [
			{
				check: "parse-error",
				severity: "low",
				title: "The file isn't valid YAML",
				explanation:
					error?.message.split("\n")[0] ?? "GitHub won't run it either.",
				fix: "Fix the YAML so GitHub can run the workflow, then audit again.",
				line: error?.linePos?.[0]?.line ?? 1,
				job: null,
			},
		];
	}
	const root = doc.contents;
	if (!isMap(root)) return [];
	const onNode =
		root.get("on", true) ?? root.get(true as unknown as string, true);
	const triggers = triggersOf(onNode);
	const ctx: Ctx = {
		text,
		lines,
		findings: [],
		external: triggers.some((t) => EXTERNAL_TRIGGERS.has(t)),
		triggers,
		context,
	};
	const privileged =
		triggers.includes("pull_request_target") ||
		triggers.includes("workflow_run");

	const permissions = root.get("permissions", true);
	const jobs = get(root, "jobs");
	const jobPairs = isMap(jobs) ? jobs.items : [];
	if (str(permissions) === "write-all") {
		add(ctx, {
			check: "write-all",
			severity: privileged ? "critical" : "high",
			title: "The workflow's token can write to everything",
			explanation:
				"permissions: write-all gives every job a token that can push code, edit releases and change settings. One compromised step can do all of that.",
			fix: FIXES.writeAll,
			line: lineOf(ctx, permissions),
			job: null,
		});
	} else if (permissions === undefined) {
		const everyJobSets =
			jobPairs.length > 0 &&
			jobPairs.every((p) => get(p.value, "permissions") !== undefined);
		if (!everyJobSets)
			add(ctx, {
				check: "no-permissions",
				severity: privileged ? "medium" : "low",
				title: "No top-level permissions",
				explanation:
					"Without a permissions block the token gets the repository's default, which on older repositories is read and write to everything.",
				fix: FIXES.noPermissions,
				line: lineOf(ctx, onNode ?? root),
				job: null,
			});
	}

	const env = get(root, "env");
	if (isMap(env)) {
		for (const pair of env.items) {
			const value = str(pair.value) ?? "";
			if (/\bsecrets\.[A-Za-z_]/.test(value)) {
				add(ctx, {
					check: "secrets-in-env",
					severity: "medium",
					title: `Secret ${str(pair.key)} is set for the whole workflow`,
					explanation:
						"A secret in workflow-level env reaches every step of every job, including third-party actions that don't need it. Give it only to the step that uses it.",
					fix: FIXES.envSecret,
					line: lineOf(ctx, pair.key),
					job: null,
				});
			}
		}
		checkEnv(ctx, env, null);
	}

	for (const jobPair of jobPairs) {
		const jobName = str(jobPair.key) ?? "job";
		const job = jobPair.value;
		if (!isMap(job)) continue;
		if (str(job.get("permissions", true)) === "write-all")
			add(ctx, {
				check: "write-all",
				severity: privileged ? "critical" : "high",
				title: `Job ${jobName} can write to everything`,
				explanation:
					"permissions: write-all gives this job a token that can push code, edit releases and change settings.",
				fix: FIXES.writeAll,
				line: lineOf(ctx, job.get("permissions", true)),
				job: jobName,
			});
		checkEnv(ctx, job.get("env", true), jobName);
		const labels = runsOnLabels(job.get("runs-on", true));
		const selfHosted =
			labels.includes("self-hosted") || labels.includes("dokploy");
		if (
			selfHosted &&
			context.repoPublic &&
			context.allowForks &&
			(triggers.includes("pull_request") ||
				triggers.includes("pull_request_target"))
		) {
			add(ctx, {
				check: "self-hosted-forks",
				severity: "critical",
				title: `Job ${jobName} runs fork pull requests on your servers`,
				explanation:
					"This repository is public and Dokploy is set to run its fork pull requests. Anyone can open one and run code on a self-hosted runner, which has privileged Docker on your build server.",
				fix: FIXES.forks,
				line: lineOf(ctx, job.get("runs-on", true)),
				job: jobName,
			});
		}
		if (job.get("uses", true)) checkUses(ctx, job.get("uses", true), jobName);
		const steps = job.get("steps", true);
		if (!isSeq(steps)) continue;
		let downloadsArtifact = false;
		for (const step of steps.items) {
			if (!isMap(step)) continue;
			const usesNode = step.get("uses", true);
			const uses = str(usesNode) ?? "";
			const withNode = step.get("with", true);
			const run = step.get("run", true);
			if (usesNode) checkUses(ctx, usesNode, jobName);
			checkEnv(ctx, step.get("env", true), jobName);
			if (run) {
				checkExpressions(ctx, run, jobName, "run");
				const script = str(run) ?? "";
				const pipe = script.match(PIPE_TO_SHELL);
				if (pipe)
					add(ctx, {
						check: "pipe-to-shell",
						severity: "medium",
						title: "A downloaded script is piped straight into a shell",
						explanation:
							"Whatever the server sends runs in this job, with its token and secrets. Download the file, check its hash, then run it.",
						fix: FIXES.pipe,
						line: lineOf(ctx, run, pipe[0]),
						job: jobName,
					});
				if (
					privileged &&
					/\bgh\s+pr\s+checkout\b|\bgit\s+(?:checkout|fetch)\b[^\n]*(?:\$\{\{[^}]*(?:head|pull_request)|refs\/pull\/)/.test(
						script,
					)
				)
					add(ctx, {
						check: "untrusted-checkout",
						severity: "critical",
						title: "Pull request code is checked out in a privileged workflow",
						explanation:
							"pull_request_target and workflow_run run with secrets and a write token. Checking out the pull request's code lets its author run anything with them.",
						fix: FIXES.checkout,
						line: lineOf(ctx, run),
						job: jobName,
					});
			}
			if (/^actions\/github-script@/i.test(uses))
				checkExpressions(ctx, get(withNode, "script"), jobName, "script");
			if (privileged && /^actions\/checkout@/i.test(uses)) {
				const ref = str(get(withNode, "ref")) ?? "";
				const repository = str(get(withNode, "repository")) ?? "";
				if (UNTRUSTED_REF.test(ref) || /head\.repo\.full_name/.test(repository))
					add(ctx, {
						check: "untrusted-checkout",
						severity: "critical",
						title: "Pull request code is checked out in a privileged workflow",
						explanation:
							"pull_request_target and workflow_run run with secrets and a write token. Checking out the pull request's code lets its author run anything with them.",
						fix: FIXES.checkout,
						line: lineOf(ctx, get(withNode, "ref") ?? usesNode),
						job: jobName,
					});
			}
			if (
				triggers.includes("workflow_run") &&
				/^(?:actions\/download-artifact|dawidd6\/action-download-artifact)@/i.test(
					uses,
				)
			)
				downloadsArtifact = true;
			if (
				triggers.includes("workflow_run") &&
				downloadsArtifact &&
				/^actions\/download-artifact@/i.test(uses) === false &&
				/^dawidd6\/action-download-artifact@/i.test(uses) === false &&
				run
			) {
				add(ctx, {
					check: "artifact-poisoning",
					severity: "high",
					title: "Artifacts from another run are used in a privileged workflow",
					explanation:
						"A workflow_run job has secrets and a write token, but the artifacts it downloads came from the triggering run, which a pull request can control. Running or sourcing them hands that run your secrets.",
					fix: FIXES.artifact,
					line: lineOf(ctx, run),
					job: jobName,
				});
				downloadsArtifact = false;
			}
			if (
				triggers.includes("pull_request_target") &&
				/^actions\/cache(?:\/save)?@/i.test(uses)
			)
				add(ctx, {
					check: "cache-poisoning",
					severity: "medium",
					title: "A cache is written in a pull_request_target workflow",
					explanation:
						"This run starts from untrusted input and saves to the base branch's cache scope. A poisoned cache then reaches your trusted builds.",
					fix: FIXES.cache,
					line: lineOf(ctx, usesNode),
					job: jobName,
				});
		}
	}

	return ctx.findings.sort(
		(a, b) =>
			severityRank(a.severity) - severityRank(b.severity) || a.line - b.line,
	);
};

const severityRank = (s: Severity) =>
	s === "critical" ? 0 : s === "high" ? 1 : s === "medium" ? 2 : 3;

export const hasCritical = (findings: WorkflowFinding[]) =>
	findings.some((f) => f.severity === "critical");
