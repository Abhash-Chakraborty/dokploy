import { createAppAuth } from "@octokit/auth-app";
import { Octokit } from "octokit";
import { deriveGithubApiUrl } from "../../../utils/providers/github";
import type { Github } from "../../github";
import {
	assignedName,
	findHardcodedSecrets,
	fingerprint,
	type HardcodedSecret,
} from "./detect";

type Provider = Pick<
	Github,
	"githubAppId" | "githubPrivateKey" | "githubInstallationId" | "githubUrl"
>;

const client = (p: Provider) =>
	new Octokit({
		authStrategy: createAppAuth,
		auth: {
			appId: p.githubAppId,
			privateKey: p.githubPrivateKey,
			installationId: p.githubInstallationId,
		},
		baseUrl: deriveGithubApiUrl(p.githubUrl),
	});

export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_FILES = 400;
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

const SKIP_DIRS =
	/(^|\/)(node_modules|vendor|vendors|third_party|dist|build|out|target|coverage|\.git|\.next|\.nuxt|\.venv|venv|__pycache__|bower_components)\//;
const LOCKFILES =
	/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|composer\.lock|Gemfile\.lock|Cargo\.lock|poetry\.lock|go\.sum|Pipfile\.lock|uv\.lock)$/;
const BINARY =
	/\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|svg|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|war|class|so|dylib|dll|exe|bin|wasm|woff2?|ttf|otf|eot|mp[34]|mov|avi|webm|ogg|wav|flac|psd|sqlite|db|pyc|o|a|lib|min\.js|map)$/i;

export const shouldScanPath = (path: string, size: number) =>
	size > 0 &&
	size <= MAX_FILE_BYTES &&
	!SKIP_DIRS.test(path) &&
	!LOCKFILES.test(path) &&
	!BINARY.test(path);

export type RepoFinding = Omit<HardcodedSecret, "value"> & {
	path: string;
	fingerprint: string;
	name: string | null;
};

export type RepoScan = {
	commitSha: string;
	filesScanned: number;
	truncated: boolean;
	findings: RepoFinding[];
};

const looksBinary = (text: string) => text.slice(0, 8000).includes("\u0000");

export const scanRepository = async (
	p: Provider,
	repo: { owner: string; repo: string; branch: string },
): Promise<RepoScan> => {
	const gh = client(p);
	const { data: branch } = await gh.rest.repos.getBranch({
		owner: repo.owner,
		repo: repo.repo,
		branch: repo.branch,
	});
	const commitSha = branch.commit.sha;
	const { data: tree } = await gh.rest.git.getTree({
		owner: repo.owner,
		repo: repo.repo,
		tree_sha: commitSha,
		recursive: "true",
	});
	const candidates = tree.tree.filter(
		(entry) =>
			entry.type === "blob" &&
			entry.path &&
			entry.sha &&
			shouldScanPath(entry.path, entry.size ?? 0),
	);
	let truncated = tree.truncated || candidates.length > MAX_FILES;
	const findings: RepoFinding[] = [];
	let bytes = 0;
	let filesScanned = 0;
	const queue = candidates.slice(0, MAX_FILES);
	const worker = async () => {
		for (let entry = queue.shift(); entry; entry = queue.shift()) {
			if (bytes + (entry.size ?? 0) > MAX_TOTAL_BYTES) {
				truncated = true;
				continue;
			}
			bytes += entry.size ?? 0;
			const { data: blob } = await gh.rest.git.getBlob({
				owner: repo.owner,
				repo: repo.repo,
				file_sha: entry.sha as string,
			});
			const text = Buffer.from(blob.content, "base64").toString("utf8");
			filesScanned++;
			if (looksBinary(text)) continue;
			for (const hit of findHardcodedSecrets(text, entry.path as string)) {
				const { value, ...rest } = hit;
				findings.push({
					...rest,
					path: entry.path as string,
					fingerprint: fingerprint(value),
					name: assignedName(text, hit),
				});
			}
		}
	};
	await Promise.all(Array.from({ length: 6 }, worker));
	findings.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
	return { commitSha, filesScanned, truncated, findings };
};

export const readRepoFile = async (
	p: Provider,
	repo: { owner: string; repo: string },
	ref: string,
	path: string,
) => {
	const { data } = await client(p).rest.repos.getContent({
		owner: repo.owner,
		repo: repo.repo,
		path,
		ref,
	});
	if (Array.isArray(data) || data.type !== "file" || !("content" in data)) {
		throw new Error(`${path} is not a file`);
	}
	return {
		sha: data.sha,
		text: Buffer.from(data.content, "base64").toString("utf8"),
	};
};

/** Re-reads the file and finds the same secret again, by fingerprint. */
export const locateRepoSecret = async (
	p: Provider,
	repo: { owner: string; repo: string },
	ref: string,
	finding: Pick<RepoFinding, "path" | "fingerprint">,
) => {
	const file = await readRepoFile(p, repo, ref, finding.path);
	const hit = findHardcodedSecrets(file.text, finding.path).find(
		(h) => fingerprint(h.value) === finding.fingerprint,
	);
	if (!hit) throw new Error("The key is no longer in this file");
	return { file, hit };
};

export const openSecretPullRequest = async (
	p: Provider,
	input: {
		owner: string;
		repo: string;
		base: string;
		branch: string;
		title: string;
		body: string;
		message: string;
		files: { path: string; content: string }[];
	},
) => {
	const gh = client(p);
	const { data: base } = await gh.rest.repos.getBranch({
		owner: input.owner,
		repo: input.repo,
		branch: input.base,
	});
	const tree = await gh.rest.git.createTree({
		owner: input.owner,
		repo: input.repo,
		base_tree: base.commit.commit.tree.sha,
		tree: input.files.map((f) => ({
			path: f.path,
			mode: "100644" as const,
			type: "blob" as const,
			content: f.content,
		})),
	});
	const commit = await gh.rest.git.createCommit({
		owner: input.owner,
		repo: input.repo,
		message: input.message,
		tree: tree.data.sha,
		parents: [base.commit.sha],
	});
	await gh.rest.git.createRef({
		owner: input.owner,
		repo: input.repo,
		ref: `refs/heads/${input.branch}`,
		sha: commit.data.sha,
	});
	const { data: pr } = await gh.rest.pulls.create({
		owner: input.owner,
		repo: input.repo,
		head: input.branch,
		base: input.base,
		title: input.title,
		body: input.body,
	});
	return { url: pr.html_url, number: pr.number };
};
