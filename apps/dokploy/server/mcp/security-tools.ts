import type { McpTool } from "./tools";

const text = (value: unknown, name: string) => {
	if (typeof value !== "string" || !value) {
		throw new Error(`\`${name}\` is required and must be a string`);
	}
	return value;
};

/** Leaked keys and workflow audits. Findings never carry a secret, only a masked preview. */
export const SECURITY_TOOLS: McpTool[] = [
	{
		name: "list_leaked_keys",
		description:
			"Keys and tokens found in pushes to connected repositories: repo, commit, file, line, kind, severity and a masked preview. Never the key itself.",
		inputSchema: {
			type: "object",
			properties: {
				status: {
					type: "string",
					enum: ["open", "revoked", "false-positive", "all"],
					description: "Only findings in this state. Defaults to open.",
				},
			},
		},
		run: async (caller, args) =>
			caller.securityCenter.leaks({
				status:
					args.status === "revoked" ||
					args.status === "false-positive" ||
					args.status === "all"
						? args.status
						: "open",
			}),
	},
	{
		name: "list_workflow_findings",
		description:
			"The newest audit of each GitHub Actions workflow file: script injection, untrusted checkouts, unpinned actions, broad permissions and more, with line numbers and fixes.",
		inputSchema: {
			type: "object",
			properties: {
				repo: {
					type: "string",
					description: "Only this repository, as owner/name.",
				},
			},
		},
		run: async (caller, args) => {
			const audits = await caller.securityCenter.workflows();
			const repo =
				typeof args.repo === "string" ? args.repo.toLowerCase() : null;
			return repo
				? audits.filter((a) => a.repo.toLowerCase() === repo)
				: audits;
		},
	},
	{
		name: "audit_workflows",
		description:
			"Audit every workflow file on a repository's default branch now and store the result. Needs the GitHub connection id from list_repositories.",
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
		},
		inputSchema: {
			type: "object",
			properties: {
				repo: { type: "string", description: "Repository as owner/name." },
				githubId: {
					type: "string",
					description: "Connection id from list_repositories.",
				},
			},
			required: ["repo", "githubId"],
		},
		run: async (caller, args) =>
			caller.securityCenter.auditNow({
				repo: text(args.repo, "repo"),
				githubId: text(args.githubId, "githubId"),
			}),
	},
];
