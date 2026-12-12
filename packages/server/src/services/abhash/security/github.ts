import { createAppAuth } from "@octokit/auth-app";
import { eq } from "drizzle-orm";
import { Octokit } from "octokit";
import { db } from "../../../db";
import { github } from "../../../db/schema";
import { deriveGithubApiUrl } from "../../../utils/providers/github";

export type SecurityProvider = NonNullable<
	Awaited<ReturnType<typeof providerById>>
>;

export const providerById = (githubId: string) =>
	db.query.github.findFirst({
		where: eq(github.githubId, githubId),
		with: { gitProvider: true },
	});

const client = (p: SecurityProvider) =>
	new Octokit({
		authStrategy: createAppAuth,
		auth: {
			appId: p.githubAppId,
			privateKey: p.githubPrivateKey,
			installationId: p.githubInstallationId,
		},
		baseUrl: deriveGithubApiUrl(p.githubUrl),
	});

export const splitRepo = (repo: string) => {
	const [owner = "", name = ""] = repo.split("/");
	return { owner, name };
};

export type ChangedFile = { filename: string; status: string; patch?: string };

const ZERO = /^0+$/;

/** Files a push changed, with their patches. A new branch compares its head commit only. */
export const pushFiles = async (
	p: SecurityProvider,
	repo: string,
	before: string | null,
	after: string,
): Promise<ChangedFile[]> => {
	const { owner, name } = splitRepo(repo);
	const octokit = client(p);
	if (!before || ZERO.test(before)) {
		const { data } = await octokit.rest.repos.getCommit({
			owner,
			repo: name,
			ref: after,
		});
		return (data.files ?? []) as ChangedFile[];
	}
	const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
		owner,
		repo: name,
		basehead: `${before}...${after}`,
	});
	return (data.files ?? []) as ChangedFile[];
};

export const readRepoFile = async (
	p: SecurityProvider,
	repo: string,
	path: string,
	ref: string,
): Promise<string | null> => {
	const { owner, name } = splitRepo(repo);
	try {
		const { data } = await client(p).rest.repos.getContent({
			owner,
			repo: name,
			path,
			ref,
		});
		return !Array.isArray(data) && data.type === "file" && "content" in data
			? Buffer.from(data.content, "base64").toString("utf8")
			: null;
	} catch {
		return null;
	}
};

export const workflowPaths = async (
	p: SecurityProvider,
	repo: string,
	ref: string,
): Promise<string[]> => {
	const { owner, name } = splitRepo(repo);
	try {
		const { data } = await client(p).rest.repos.getContent({
			owner,
			repo: name,
			path: ".github/workflows",
			ref,
		});
		return Array.isArray(data)
			? data
					.filter((e) => e.type === "file" && /\.ya?ml$/i.test(e.name))
					.map((e) => e.path)
			: [];
	} catch {
		return [];
	}
};

export const repoInfo = async (
	p: SecurityProvider,
	repo: string,
): Promise<{ isPublic: boolean; defaultBranch: string; headSha: string }> => {
	const { owner, name } = splitRepo(repo);
	const octokit = client(p);
	const { data } = await octokit.rest.repos.get({ owner, repo: name });
	const { data: branch } = await octokit.rest.repos.getBranch({
		owner,
		repo: name,
		branch: data.default_branch,
	});
	return {
		isPublic: !data.private,
		defaultBranch: data.default_branch,
		headSha: branch.commit.sha,
	};
};

/** The workflow file and commit a run uses, to look up its audit. */
export const workflowRunFile = async (
	p: SecurityProvider,
	repo: string,
	runId: number,
): Promise<{ path: string; sha: string } | null> => {
	const { owner, name } = splitRepo(repo);
	const { data } = await client(p).rest.actions.getWorkflowRun({
		owner,
		repo: name,
		run_id: runId,
	});
	const path = (data as { path?: string }).path?.split("@")[0];
	return path ? { path, sha: data.head_sha } : null;
};
