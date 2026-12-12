import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { paths } from "../../../constants";
import { redactText as redactCredentials } from "../agents/redact";
import { redactText as redactKnown } from "../jobs/logs";

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

export const CI_LOG_MAX_BYTES = 20 * 1024 * 1024;

export const ciLogDir = () => path.join(paths().LOGS_PATH, "abhash-ci");

export const ciLogPath = (organizationId: string, jobId: number) => {
	if (!/^[\w-]+$/.test(organizationId) || !Number.isSafeInteger(jobId))
		throw new Error("Invalid CI log name");
	return path.join(ciLogDir(), organizationId, `${jobId}.log.gz`);
};

type FetchLike = (
	url: string,
	init?: {
		headers?: Record<string, string>;
		redirect?: "manual" | "follow";
	},
) => Promise<{
	status: number;
	ok: boolean;
	headers: { get(name: string): string | null };
	arrayBuffer(): Promise<ArrayBuffer>;
}>;

/**
 * GitHub answers the log request with a redirect to a signed URL that lives
 * for about a minute. The token goes only to GitHub, never to the storage
 * host behind the redirect.
 */
export const downloadJobLog = async (input: {
	apiUrl: string;
	token: string;
	repo: string;
	jobId: number;
	fetchImpl?: FetchLike;
}): Promise<string> => {
	const fetchImpl = input.fetchImpl ?? (fetch as unknown as FetchLike);
	const url = `${input.apiUrl.replace(/\/+$/, "")}/repos/${input.repo}/actions/jobs/${input.jobId}/logs`;
	const first = await fetchImpl(url, {
		redirect: "manual",
		headers: {
			Accept: "application/vnd.github+json",
			Authorization: `Bearer ${input.token}`,
			"X-GitHub-Api-Version": "2022-11-28",
		},
	});
	let response = first;
	if (first.status >= 300 && first.status < 400) {
		const location = first.headers.get("location");
		if (!location) throw new Error("GitHub sent a redirect without a target");
		response = await fetchImpl(location, { redirect: "follow" });
	}
	if (response.status === 404 || response.status === 410)
		throw new Error("GitHub has no log for this job, or it expired");
	if (response.status === 403)
		throw new Error(
			"GitHub refused the log. Approve the Actions permission for the app",
		);
	if (!response.ok)
		throw new Error(`GitHub answered ${response.status} for the job log`);
	return Buffer.from(await response.arrayBuffer()).toString("utf8");
};

/** Masks Vault values first, then anything shaped like a credential. */
export const redactCiLog = (text: string, secrets: Iterable<string>) =>
	redactCredentials(redactKnown(text, secrets));

/** Keeps the end of an oversized log, where failures are. */
/** Separates runner output from step log pages in a live log read. */
export const LIVE_LOG_MARK = "::dokploy-live-pages::";

/** Masks live runner output the same way stored logs are masked. */
export const maskLiveLog = (stdout: string, secrets: string[]): string[] => {
	const [runner = "", pages = ""] = stdout.split(`${LIVE_LOG_MARK}\n`);
	const text = [runner.trimEnd(), pages.trimEnd()].filter(Boolean).join("\n");
	if (!text) return [];
	return redactCiLog(text, secrets)
		.split("\n")
		.map((line) => line.replace(/^\uFEFF/, ""));
};

export const capLog = (text: string, maxBytes = CI_LOG_MAX_BYTES) => {
	const size = Buffer.byteLength(text, "utf8");
	if (size <= maxBytes) return text;
	const tail = Buffer.from(text, "utf8")
		.subarray(size - maxBytes)
		.toString("utf8");
	const start = tail.indexOf("\n") + 1;
	const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
	return `[Dokploy kept the last ${mb(maxBytes)} MB of a ${mb(size)} MB log]\n${tail.slice(start)}`;
};

export const writeCiLog = async (file: string, text: string) => {
	await fs.mkdir(path.dirname(file), { recursive: true });
	const body = await gzip(Buffer.from(text, "utf8"));
	await fs.writeFile(file, body, { mode: 0o600 });
	return body.length;
};

export const readCiLog = async (file: string): Promise<string | null> => {
	try {
		return (await gunzip(await fs.readFile(file))).toString("utf8");
	} catch {
		return null;
	}
};

export const removeCiLog = (file: string) => fs.rm(file, { force: true });
