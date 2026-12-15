import { createAppAuth } from "@octokit/auth-app";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { Octokit } from "octokit";
import { db } from "../../../db";
import { applications, compose, github } from "../../../db/schema";
import { deriveGithubApiUrl } from "../../../utils/providers/github";
import type { Github } from "../../github";

export type Provider = Pick<
	Github,
	| "githubId"
	| "githubAppId"
	| "githubPrivateKey"
	| "githubInstallationId"
	| "githubUrl"
	| "githubAppName"
>;

const appClient = (p: Provider) =>
	new Octokit({
		authStrategy: createAppAuth,
		auth: { appId: p.githubAppId, privateKey: p.githubPrivateKey },
		baseUrl: deriveGithubApiUrl(p.githubUrl),
	});

export const installationClient = (p: Provider): Octokit =>
	new Octokit({
		authStrategy: createAppAuth,
		auth: {
			appId: p.githubAppId,
			privateKey: p.githubPrivateKey,
			installationId: p.githubInstallationId,
		},
		baseUrl: deriveGithubApiUrl(p.githubUrl),
	});

export type HubAccount = {
	githubId: string;
	login: string;
	type: string;
	avatarUrl: string | null;
	appUrl: string | null;
};

const TTL_MS = 60_000;
const accountCache = new Map<string, { at: number; value: HubAccount }>();
const repoCache = new Map<string, { at: number; value: HubRepo[] }>();

export const forgetHubCache = () => {
	accountCache.clear();
	repoCache.clear();
};

/** The GitHub user or organization an installation belongs to. */
export const installationAccount = async (
	p: Provider,
	installationId = p.githubInstallationId,
): Promise<HubAccount> => {
	const key = `${p.githubId}:${installationId}`;
	const hit = accountCache.get(key);
	if (hit && Date.now() - hit.at < TTL_MS * 10) return hit.value;
	const { data } = await appClient(p).rest.apps.getInstallation({
		installation_id: Number(installationId),
	});
	const account = (data.account ?? {}) as {
		login?: string;
		slug?: string;
		type?: string;
		avatar_url?: string;
	};
	const value: HubAccount = {
		githubId: p.githubId,
		login: account.login ?? account.slug ?? "unknown",
		type: account.type ?? "Organization",
		avatarUrl: account.avatar_url ?? null,
		appUrl: p.githubAppName,
	};
	accountCache.set(key, { at: Date.now(), value });
	return value;
};

export type HubRepo = {
	githubId: string;
	owner: string;
	name: string;
	fullName: string;
	private: boolean;
	archived: boolean;
	defaultBranch: string;
	description: string | null;
	language: string | null;
	pushedAt: string | null;
	htmlUrl: string;
};

export const installationRepos = async (p: Provider): Promise<HubRepo[]> => {
	const hit = repoCache.get(p.githubId);
	if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
	const client = installationClient(p);
	const repos = (await client.paginate(
		client.rest.apps.listReposAccessibleToInstallation,
		{ per_page: 100 },
	)) as unknown as {
		name: string;
		full_name: string;
		owner: { login: string };
		private: boolean;
		archived?: boolean;
		default_branch?: string;
		description: string | null;
		language?: string | null;
		pushed_at?: string | null;
		html_url: string;
	}[];
	const value = repos.map((r) => ({
		githubId: p.githubId,
		owner: r.owner.login,
		name: r.name,
		fullName: r.full_name,
		private: r.private,
		archived: !!r.archived,
		defaultBranch: r.default_branch ?? "main",
		description: r.description,
		language: r.language ?? null,
		pushedAt: r.pushed_at ?? null,
		htmlUrl: r.html_url,
	}));
	repoCache.set(p.githubId, { at: Date.now(), value });
	return value;
};

export type Detected = {
	kind: "application" | "compose";
	buildType: "dockerfile" | "railpack" | "nixpacks";
	composePath?: string;
	reason: string;
};

export type Framework = {
	name: string;
	/** A slug in the bundled simple-icons set, when it has one. */
	icon: string | null;
};

export type DetectedRepository = Detected & {
	port: number | null;
	envKeys: string[];
	framework: Framework | null;
};

const ENV_EXAMPLES = [".env.example", ".env.sample"];

/** The port from the last EXPOSE line, which belongs to the final stage. */
export const exposedPort = (dockerfile: string): number | null => {
	let port: number | null = null;
	for (const line of dockerfile.split("\n")) {
		const match = /^\s*EXPOSE\s+(\d+)/i.exec(line);
		const value = match?.[1] ? Number(match[1]) : Number.NaN;
		if (value >= 1 && value <= 65535) port = value;
	}
	return port;
};

export const envExampleKeys = (text: string): string[] => {
	const keys: string[] = [];
	for (const raw of text.split("\n")) {
		const line = raw.trim().replace(/^export\s+/, "");
		if (!line || line.startsWith("#")) continue;
		const key = line.split("=")[0]?.trim() ?? "";
		if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !keys.includes(key))
			keys.push(key);
	}
	return keys;
};

const COMPOSE_FILES = [
	"compose.yaml",
	"compose.yml",
	"docker-compose.yaml",
	"docker-compose.yml",
];

/** A first guess at how to run a repository, from the files at its root. */
export const detectFromFiles = (files: string[]): Detected => {
	const names = new Set(files.map((f) => f.toLowerCase()));
	const composeFile = COMPOSE_FILES.find((f) => names.has(f));
	if (names.has("dockerfile"))
		return {
			kind: "application",
			buildType: "dockerfile",
			reason: "Found a Dockerfile.",
		};
	if (composeFile)
		return {
			kind: "compose",
			buildType: "dockerfile",
			composePath: `./${files.find((f) => f.toLowerCase() === composeFile)}`,
			reason: `Found ${composeFile}.`,
		};
	return {
		kind: "application",
		buildType: "railpack",
		reason: "No Dockerfile, so Railpack detects the stack and builds it.",
	};
};

const NODE_FRAMEWORKS: [test: (dep: string) => boolean, Framework][] = [
	[(d) => d === "next", { name: "Next.js", icon: "nextdotjs" }],
	[(d) => d === "nuxt" || d === "nuxt3", { name: "Nuxt", icon: "nuxt" }],
	[(d) => d.startsWith("@remix-run/"), { name: "Remix", icon: null }],
	[(d) => d === "@sveltejs/kit", { name: "SvelteKit", icon: "svelte" }],
	[(d) => d === "astro", { name: "Astro", icon: "astro" }],
	[(d) => d === "@angular/core", { name: "Angular", icon: "angular" }],
	[(d) => d === "@nestjs/core", { name: "NestJS", icon: "nestjs" }],
	[(d) => d === "hono", { name: "Hono", icon: null }],
	[(d) => d === "fastify", { name: "Fastify", icon: "fastify" }],
	[(d) => d === "express", { name: "Express", icon: "express" }],
	[(d) => d === "vite", { name: "Vite", icon: "vite" }],
];

const PYTHON_FRAMEWORKS: [pkg: string, Framework][] = [
	["fastapi", { name: "FastAPI", icon: "fastapi" }],
	["django", { name: "Django", icon: "django" }],
	["flask", { name: "Flask", icon: "flask" }],
];

const FRAMEWORK_MANIFESTS = [
	"package.json",
	"requirements.txt",
	"pyproject.toml",
	"Gemfile",
	"composer.json",
];

const parseJson = (text: string | null | undefined) => {
	try {
		const value = text ? JSON.parse(text) : null;
		return value && typeof value === "object" ? value : null;
	} catch {
		return null;
	}
};

const dependencyNames = (
	manifest: Record<string, unknown> | null,
	keys = ["dependencies", "devDependencies"],
) =>
	keys.flatMap((key) => {
		const deps = manifest?.[key];
		return deps && typeof deps === "object" ? Object.keys(deps) : [];
	});

const mentionsPackage = (text: string, pkg: string) =>
	new RegExp(`(^|[\\s"'\\[,])${pkg}(?![\\w-])`, "im").test(text);

/**
 * Names the framework from root files, keyed by file name with their text
 * (null when only presence matters or the read failed).
 */
export const detectFramework = (
	files: Record<string, string | null>,
): Framework | null => {
	const byName = new Map(
		Object.entries(files).map(([name, text]) => [name.toLowerCase(), text]),
	);
	if (byName.has("package.json")) {
		const deps = dependencyNames(parseJson(byName.get("package.json")));
		for (const [test, framework] of NODE_FRAMEWORKS)
			if (deps.some(test)) return framework;
	}
	const python = [
		byName.get("requirements.txt"),
		byName.get("pyproject.toml"),
	].join("\n");
	for (const [pkg, framework] of PYTHON_FRAMEWORKS)
		if (mentionsPackage(python, pkg)) return framework;
	if (byName.has("go.mod")) return { name: "Go", icon: "go" };
	if (mentionsPackage(byName.get("gemfile") ?? "", "rails"))
		return { name: "Rails", icon: "rubyonrails" };
	const composer = dependencyNames(parseJson(byName.get("composer.json")), [
		"require",
	]);
	if (composer.includes("laravel/framework"))
		return { name: "Laravel", icon: "laravel" };
	if (byName.has("index.html") && !byName.has("package.json"))
		return { name: "Static site", icon: null };
	return null;
};

export const detectRepository = async (
	p: Provider,
	owner: string,
	repo: string,
	branch: string,
): Promise<DetectedRepository> => {
	const client = installationClient(p);
	const { data } = await client.rest.repos.getContent({
		owner,
		repo,
		path: "",
		ref: branch,
	});
	const files = Array.isArray(data) ? data.map((entry) => entry.name) : [];
	const detected = detectFromFiles(files);
	const readFile = async (path: string) => {
		try {
			const { data: file } = await client.rest.repos.getContent({
				owner,
				repo,
				path,
				ref: branch,
			});
			return !Array.isArray(file) && file.type === "file" && "content" in file
				? Buffer.from(file.content, "base64").toString("utf8")
				: null;
		} catch {
			return null;
		}
	};
	const dockerfile =
		detected.buildType === "dockerfile" && detected.kind === "application"
			? files.find((f) => f.toLowerCase() === "dockerfile")
			: undefined;
	const envExample = files.find((f) => ENV_EXAMPLES.includes(f.toLowerCase()));
	const manifests = new Set(FRAMEWORK_MANIFESTS.map((f) => f.toLowerCase()));
	const [dockerfileText, envText, frameworkFiles] = await Promise.all([
		dockerfile ? readFile(dockerfile) : null,
		envExample ? readFile(envExample) : null,
		Promise.all(
			files.map(
				async (f) =>
					[
						f,
						manifests.has(f.toLowerCase()) ? await readFile(f) : null,
					] as const,
			),
		),
	]);
	return {
		...detected,
		port: dockerfileText ? exposedPort(dockerfileText) : null,
		envKeys: envText ? envExampleKeys(envText) : [],
		framework: detectFramework(Object.fromEntries(frameworkFiles)),
	};
};

export type Deployed = {
	type: "application" | "compose";
	id: string;
	name: string;
	environmentId: string;
	projectId: string;
};

/** Services in the organization already built from each repository. */
export const deployedByRepo = async (
	organizationId: string,
	githubIds: string[],
): Promise<Record<string, Deployed[]>> => {
	if (githubIds.length === 0) return {};
	const [apps, stacks] = await Promise.all([
		db.query.applications.findMany({
			where: and(
				inArray(applications.githubId, githubIds),
				isNotNull(applications.repository),
			),
			columns: {
				applicationId: true,
				name: true,
				owner: true,
				repository: true,
				environmentId: true,
			},
			with: { environment: { with: { project: true } } },
		}),
		db.query.compose.findMany({
			where: and(
				inArray(compose.githubId, githubIds),
				isNotNull(compose.repository),
			),
			columns: {
				composeId: true,
				name: true,
				owner: true,
				repository: true,
				environmentId: true,
			},
			with: { environment: { with: { project: true } } },
		}),
	]);
	const out: Record<string, Deployed[]> = {};
	const add = (owner: string | null, repo: string | null, d: Deployed) => {
		if (!owner || !repo) return;
		const key = `${owner}/${repo}`.toLowerCase();
		const list = out[key] ?? [];
		list.push(d);
		out[key] = list;
	};
	for (const a of apps) {
		if (a.environment.project.organizationId !== organizationId) continue;
		add(a.owner, a.repository, {
			type: "application",
			id: a.applicationId,
			name: a.name,
			environmentId: a.environmentId,
			projectId: a.environment.projectId,
		});
	}
	for (const c of stacks) {
		if (c.environment.project.organizationId !== organizationId) continue;
		add(c.owner, c.repository, {
			type: "compose",
			id: c.composeId,
			name: c.name,
			environmentId: c.environmentId,
			projectId: c.environment.projectId,
		});
	}
	return out;
};

/**
 * One GitHub App can be installed on several organizations. Each extra
 * installation gets its own provider row (webhooks find their provider by
 * installation id), sharing the app's credentials. An installation on a
 * GitHub organization is shared with the team from the start.
 */
export const addInstallation = async (
	sourceGithubId: string,
	installationId: string,
	organizationId: string,
	userId: string,
) => {
	const source = await db.query.github.findFirst({
		where: eq(github.githubId, sourceGithubId),
		with: { gitProvider: true },
	});
	if (!source || source.gitProvider.organizationId !== organizationId)
		return null;
	const existing = await db.query.github.findFirst({
		where: and(
			eq(github.githubAppId, source.githubAppId ?? -1),
			eq(github.githubInstallationId, installationId),
		),
	});
	if (existing) return existing;
	const account = await installationAccount(source, installationId).catch(
		() => null,
	);
	const { createGithub } = await import("../../github");
	const created = await createGithub(
		{
			name: account
				? `GitHub · ${account.login}`
				: `${source.gitProvider.name} (2)`,
			githubAppName: source.githubAppName ?? undefined,
			githubAppId: source.githubAppId ?? undefined,
			githubClientId: source.githubClientId ?? undefined,
			githubClientSecret: source.githubClientSecret ?? undefined,
			githubWebhookSecret: source.githubWebhookSecret,
			githubPrivateKey: source.githubPrivateKey ?? undefined,
			githubUrl: source.githubUrl,
		},
		organizationId,
		userId,
		{ sharedWithOrganization: account?.type === "Organization" },
	);
	if (!created) return null;
	await db
		.update(github)
		.set({ githubInstallationId: installationId })
		.where(eq(github.githubId, created.githubId));
	forgetHubCache();
	return created;
};

export type InstallationGrants = {
	permissions: Record<string, string>;
	events: string[];
};

/** What an installation has actually approved, which can lag the app's manifest. */
export const installationGrants = async (
	p: Provider,
): Promise<InstallationGrants> => {
	const { data } = await appClient(p).rest.apps.getInstallation({
		installation_id: Number(p.githubInstallationId),
	});
	return {
		permissions: (data.permissions ?? {}) as Record<string, string>,
		events: data.events ?? [],
	};
};

/** A single-use runner registration for one repository. */
export const generateJitConfig = async (
	p: Provider,
	owner: string,
	repo: string,
	input: { name: string; labels: string[] },
): Promise<string> => {
	const { data } = await installationClient(p).request(
		"POST /repos/{owner}/{repo}/actions/runners/generate-jitconfig",
		{
			owner,
			repo,
			name: input.name,
			runner_group_id: 1,
			labels: input.labels,
			work_folder: "_work",
		},
	);
	return data.encoded_jit_config;
};

/**
 * Whether GitHub has the named runner working on a job; null when the
 * runner isn't registered (any more) or GitHub didn't answer.
 */
export const runnerBusy = async (
	p: Provider,
	owner: string,
	repo: string,
	name: string,
): Promise<boolean | null> => {
	try {
		const { data } = await installationClient(p).request(
			"GET /repos/{owner}/{repo}/actions/runners",
			{ owner, repo, name, per_page: 10 },
		);
		const runner = data.runners.find((r) => r.name === name);
		return runner ? runner.busy : null;
	} catch {
		return null;
	}
};

export type WorkflowRunOrigin = {
	event: string;
	headRepository: string | null;
};

export const workflowRunOrigin = async (
	p: Provider,
	owner: string,
	repo: string,
	runId: number,
): Promise<WorkflowRunOrigin> => {
	const { data } = await installationClient(p).rest.actions.getWorkflowRun({
		owner,
		repo,
		run_id: runId,
	});
	return {
		event: data.event,
		headRepository: data.head_repository?.full_name ?? null,
	};
};

export const repoActionsPublicKey = async (
	p: Provider,
	owner: string,
	repo: string,
): Promise<{ keyId: string; key: string }> => {
	const { data } = await installationClient(p).rest.actions.getRepoPublicKey({
		owner,
		repo,
	});
	return { keyId: data.key_id, key: data.key };
};

export const putRepoActionsSecret = async (
	p: Provider,
	owner: string,
	repo: string,
	input: { name: string; encryptedValue: string; keyId: string },
): Promise<void> => {
	await installationClient(p).rest.actions.createOrUpdateRepoSecret({
		owner,
		repo,
		secret_name: input.name,
		encrypted_value: input.encryptedValue,
		key_id: input.keyId,
	});
};

export const branchHeadSha = async (
	p: Provider,
	owner: string,
	repo: string,
	branch: string,
): Promise<string> => {
	const { data } = await installationClient(p).rest.repos.getBranch({
		owner,
		repo,
		branch,
	});
	return data.commit.sha;
};

export type CommitState = "pending" | "success" | "failure" | "error";

export const postCommitStatus = async (
	p: Provider,
	owner: string,
	repo: string,
	sha: string,
	input: {
		state: CommitState;
		context: string;
		description: string;
		targetUrl?: string;
	},
): Promise<void> => {
	await installationClient(p).rest.repos.createCommitStatus({
		owner,
		repo,
		sha,
		state: input.state,
		context: input.context,
		description: input.description.slice(0, 140),
		target_url: input.targetUrl,
	});
};

/** A short-lived installation token, for calls Octokit can't stream (job logs). */
export const installationToken = async (p: Provider): Promise<string> => {
	if (!p.githubAppId || !p.githubPrivateKey || !p.githubInstallationId)
		throw new Error("This GitHub connection isn't finished");
	// Through the client so the token request goes to this connection's
	// GitHub (Enterprise Server included), not always to github.com.
	const { token } = (await installationClient(p).auth({
		type: "installation",
	})) as { token: string };
	return token;
};

export const githubApiBase = (p: Pick<Provider, "githubUrl">): string =>
	deriveGithubApiUrl(p.githubUrl);

export type WorkflowRunInfo = {
	event: string;
	prNumber: number | null;
	actor: string | null;
	headBranch: string | null;
	headSha: string;
	/** The workflow file, such as .github/workflows/ci.yml. */
	path: string | null;
	runNumber: number | null;
};

export const workflowRunInfo = async (
	p: Provider,
	owner: string,
	repo: string,
	runId: number,
): Promise<WorkflowRunInfo> => {
	const { data } = await installationClient(p).rest.actions.getWorkflowRun({
		owner,
		repo,
		run_id: runId,
	});
	return {
		event: data.event,
		prNumber: data.pull_requests?.[0]?.number ?? null,
		actor: data.triggering_actor?.login ?? data.actor?.login ?? null,
		headBranch: data.head_branch ?? null,
		headSha: data.head_sha,
		path: data.path ?? null,
		runNumber: data.run_number ?? null,
	};
};

export type WorkflowJobInfo = {
	status: string;
	conclusion: string | null;
	startedAt: string | null;
	completedAt: string | null;
	runnerName: string | null;
	steps: {
		number: number;
		name: string;
		status: string;
		conclusion: string | null;
		startedAt: string | null;
		completedAt: string | null;
	}[];
};

export const workflowJobInfo = async (
	p: Provider,
	owner: string,
	repo: string,
	jobId: number,
): Promise<WorkflowJobInfo> => {
	const { data } = await installationClient(
		p,
	).rest.actions.getJobForWorkflowRun({ owner, repo, job_id: jobId });
	return {
		status: data.status,
		conclusion: data.conclusion ?? null,
		startedAt: data.started_at ?? null,
		completedAt: data.completed_at ?? null,
		runnerName: data.runner_name ?? null,
		steps: (data.steps ?? []).map((s) => ({
			number: s.number,
			name: s.name,
			status: s.status,
			conclusion: s.conclusion ?? null,
			startedAt: s.started_at ?? null,
			completedAt: s.completed_at ?? null,
		})),
	};
};

/** Needs the Actions write permission on the installation. */
export const rerunFailedJobs = async (
	p: Provider,
	owner: string,
	repo: string,
	runId: number,
): Promise<void> => {
	await installationClient(p).request(
		"POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs",
		{ owner, repo, run_id: runId },
	);
};

/** Cancels a workflow run; `force` also stops jobs that ignore always(). */
export const cancelWorkflowRun = async (
	p: Provider,
	owner: string,
	repo: string,
	runId: number,
	force = false,
): Promise<void> => {
	await installationClient(p).request(
		force
			? "POST /repos/{owner}/{repo}/actions/runs/{run_id}/force-cancel"
			: "POST /repos/{owner}/{repo}/actions/runs/{run_id}/cancel",
		{ owner, repo, run_id: runId },
	);
};

/** One text file from a repository at a ref, or null when it isn't there. */
export const readRepoFile = async (
	p: Provider,
	owner: string,
	repo: string,
	path: string,
	ref: string,
): Promise<string | null> => {
	try {
		const { data } = await installationClient(p).rest.repos.getContent({
			owner,
			repo,
			path,
			ref,
		});
		return !Array.isArray(data) && data.type === "file" && "content" in data
			? Buffer.from(data.content, "base64").toString("utf8")
			: null;
	} catch (error) {
		if ((error as { status?: number }).status === 404) return null;
		throw error;
	}
};

const ownerCache = new Map<
	string,
	{ at: number; value: { login: string; type: string } | null }
>();

/** The user or organization that owns the GitHub App itself. */
export const appOwner = async (
	p: Provider,
): Promise<{ login: string; type: string } | null> => {
	const key = `${p.githubAppId}:${p.githubUrl}`;
	const hit = ownerCache.get(key);
	if (hit && Date.now() - hit.at < TTL_MS * 10) return hit.value;
	const value = await appClient(p)
		.rest.apps.getAuthenticated()
		.then(({ data }) => {
			const owner = (data?.owner ?? null) as {
				login?: string;
				type?: string;
			} | null;
			return owner?.login
				? { login: owner.login, type: owner.type ?? "User" }
				: null;
		})
		.catch(() => null);
	ownerCache.set(key, { at: Date.now(), value });
	return value;
};

const MAX_WORKFLOW_FILES = 40;
const MAX_WORKFLOW_BYTES = 256 * 1024;

/** The workflow files of a repository at a ref, with their text. */
export const readWorkflowFiles = async (
	p: Provider,
	owner: string,
	repo: string,
	ref: string,
): Promise<{ path: string; text: string; sha: string }[]> => {
	const client = installationClient(p);
	let entries: { path: string; name: string; type: string; size: number }[];
	try {
		const { data } = await client.rest.repos.getContent({
			owner,
			repo,
			path: ".github/workflows",
			ref,
		});
		entries = Array.isArray(data) ? data : [];
	} catch (error) {
		if ((error as { status?: number }).status === 404) return [];
		throw error;
	}
	const files = entries
		.filter(
			(e) =>
				e.type === "file" &&
				/\.ya?ml$/i.test(e.name) &&
				e.size <= MAX_WORKFLOW_BYTES,
		)
		.slice(0, MAX_WORKFLOW_FILES);
	const out = await Promise.all(
		files.map(async (f) => {
			const { data } = await client.rest.repos.getContent({
				owner,
				repo,
				path: f.path,
				ref,
			});
			return !Array.isArray(data) && data.type === "file" && "content" in data
				? {
						path: f.path,
						text: Buffer.from(data.content, "base64").toString("utf8"),
						sha: data.sha,
					}
				: null;
		}),
	);
	return out.filter((f): f is { path: string; text: string; sha: string } =>
		Boolean(f),
	);
};
