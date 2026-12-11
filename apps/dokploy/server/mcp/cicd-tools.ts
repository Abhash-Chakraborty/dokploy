import type { McpTool } from "./tools";

const text = (value: unknown, name: string) => {
	if (typeof value !== "string" || !value) {
		throw new Error(`\`${name}\` is required and must be a string`);
	}
	return value;
};

const maybeText = (value: unknown) =>
	typeof value === "string" && value ? value : undefined;

const maybeBool = (value: unknown) =>
	typeof value === "boolean" ? value : undefined;

const maybeNumber = (value: unknown) =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;

const repoArg = {
	repo: {
		type: "string",
		description: "Repository as owner/name.",
	},
} as const;

/**
 * Repositories and CI/CD. Like every other tool these call the same API as
 * the dashboard with the caller's own session, so an agent can do no more
 * than its key or person can.
 */
export const CICD_TOOLS: McpTool[] = [
	{
		name: "list_repositories",
		description:
			"Every repository the connected GitHub Apps can read, per account or organization, with the services already deployed from each.",
		inputSchema: {
			type: "object",
			properties: {
				query: {
					type: "string",
					description: "Only repositories whose owner/name contains this.",
				},
			},
		},
		run: async (caller, args) => {
			const { accounts, deployed } = await caller.githubHub.overview();
			const q = maybeText(args.query)?.toLowerCase();
			return accounts.map((account) => ({
				githubId: account.githubId,
				account: account.login,
				error: account.error,
				repositories: account.repos
					.filter((r) => !r.archived)
					.filter((r) => !q || r.fullName.toLowerCase().includes(q))
					.map((r) => ({
						repo: r.fullName,
						defaultBranch: r.defaultBranch,
						private: r.private,
						pushedAt: r.pushedAt,
						deployedAs: deployed[r.fullName.toLowerCase()] ?? [],
					})),
			}));
		},
	},
	{
		name: "deploy_repository",
		description:
			"Create a service from a GitHub repository and start its first deployment. Detects Dockerfile, Compose or Railpack unless told. Push-to-deploy is on afterwards.",
		annotations: { destructiveHint: false, idempotentHint: false },
		inputSchema: {
			type: "object",
			properties: {
				githubId: {
					type: "string",
					description: "Connection id from list_repositories.",
				},
				owner: { type: "string", description: "Account or organization." },
				repo: {
					type: "string",
					description: "Repository name, without the owner.",
				},
				branch: {
					type: "string",
					description:
						"Branch to deploy. Defaults to the repository's default.",
				},
				name: { type: "string", description: "Service name." },
				kind: { type: "string", enum: ["application", "compose"] },
				buildType: {
					type: "string",
					enum: ["dockerfile", "railpack", "nixpacks"],
				},
				projectId: {
					type: "string",
					description:
						"Existing project. Omit to create one named after the repository.",
				},
				serverId: {
					type: "string",
					description: "Server to run it on. Omit for the Dokploy host.",
				},
			},
			required: ["githubId", "owner", "repo"],
		},
		run: async (caller, args) => {
			const githubId = text(args.githubId, "githubId");
			const owner = text(args.owner, "owner");
			const repo = text(args.repo, "repo");
			let branch = maybeText(args.branch);
			if (!branch) {
				const { accounts } = await caller.githubHub.overview();
				branch =
					accounts
						.flatMap((a) => a.repos)
						.find(
							(r) =>
								r.fullName.toLowerCase() === `${owner}/${repo}`.toLowerCase(),
						)?.defaultBranch ?? "main";
			}
			const detected = await caller.githubHub.detect({
				githubId,
				owner,
				repo,
				branch,
			});
			const kind =
				(maybeText(args.kind) as "application" | "compose" | undefined) ??
				detected.kind;
			return caller.githubHub.deploy({
				githubId,
				owner,
				repo,
				branch,
				kind,
				buildType:
					(maybeText(args.buildType) as
						| "dockerfile"
						| "railpack"
						| "nixpacks"
						| undefined) ?? detected.buildType,
				composePath: detected.composePath,
				name: maybeText(args.name) ?? repo,
				projectId: maybeText(args.projectId),
				serverId: maybeText(args.serverId) ?? null,
			});
		},
	},
	{
		name: "ci_status",
		description:
			"CI runner settings, per-repository rules and recent jobs (status, server, workflow, timing).",
		inputSchema: { type: "object", properties: {} },
		run: async (caller) => {
			const [settings, repos, jobs] = await Promise.all([
				caller.ci.settings(),
				caller.ci.repos(),
				caller.ci.jobs(),
			]);
			return { settings, repos, jobs: jobs.slice(0, 30) };
		},
	},
	{
		name: "configure_ci",
		description:
			"Change CI runner settings. Only the fields you pass change. servers takes server ids, or __local__ for the Dokploy host.",
		annotations: { destructiveHint: false, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				enabled: { type: "boolean" },
				servers: { type: "array", items: { type: "string" } },
				maxPerServer: { type: "number" },
				maxTotal: { type: "number" },
				cpus: { type: "number" },
				memoryGb: { type: "number" },
				cache: {
					type: "boolean",
					description: "Keep a Docker cache per repository.",
				},
				timeoutMinutes: { type: "number" },
			},
		},
		run: async (caller, args) => {
			const { settings } = await caller.ci.settings();
			const next: Record<string, unknown> = { ...settings };
			for (const key of ["enabled", "cache"]) {
				const v = maybeBool(args[key]);
				if (v !== undefined) next[key] = v;
			}
			for (const key of [
				"maxPerServer",
				"maxTotal",
				"cpus",
				"memoryGb",
				"timeoutMinutes",
			]) {
				const v = maybeNumber(args[key]);
				if (v !== undefined) next[key] = v;
			}
			if (Array.isArray(args.servers)) next.servers = args.servers;
			return caller.ci.saveSettings(next as typeof settings);
		},
	},
	{
		name: "set_ci_repository",
		description:
			"Per-repository CI rules: allow jobs from fork pull requests (off by default) and run without cache.",
		annotations: { destructiveHint: false, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: {
				...repoArg,
				allowForks: { type: "boolean" },
				noCache: { type: "boolean" },
			},
			required: ["repo"],
		},
		run: async (caller, args) =>
			caller.ci.saveRepo({
				repo: text(args.repo, "repo"),
				allowForks: maybeBool(args.allowForks),
				noCache: maybeBool(args.noCache),
			}),
	},
	{
		name: "clear_ci_cache",
		description:
			"Delete a repository's CI cache on every server. The next job starts cold.",
		annotations: { destructiveHint: true, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: repoArg,
			required: ["repo"],
		},
		run: async (caller, args) =>
			caller.ci.clearCache({ repo: text(args.repo, "repo") }),
	},
	{
		name: "sync_ci_secrets",
		description:
			"Push the Vault secrets mapped to a repository into its GitHub Actions secrets. Values are encrypted for GitHub and never returned.",
		annotations: { destructiveHint: false, idempotentHint: true },
		inputSchema: {
			type: "object",
			properties: repoArg,
			required: ["repo"],
		},
		run: async (caller, args) =>
			caller.ci.syncSecrets({ repo: text(args.repo, "repo") }),
	},
];
