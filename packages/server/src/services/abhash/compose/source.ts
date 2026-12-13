import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import type { Compose } from "@dokploy/server/services/compose";
import {
	applyComposeFilePatch,
	getComposePath,
} from "@dokploy/server/utils/docker/domain";
import { execAsyncRemote } from "@dokploy/server/utils/process/execAsync";
import { quote } from "shell-quote";
import { stringify } from "yaml";
import { analyzeCompose, type ComposeAnalysis } from "./analysis";

const EXAMPLE_FILES = [
	".env.example",
	".env.sample",
	".env.template",
	"example.env",
];

export interface ComposeSource {
	yaml: string;
	envExample?: string;
}

const readRemote = async (serverId: string, path: string) => {
	try {
		const { stdout } = await execAsyncRemote(
			serverId,
			`cat ${quote([path])} 2>/dev/null || true`,
		);
		return stdout || null;
	} catch {
		return null;
	}
};

const readFile = async (compose: Compose, path: string) => {
	if (compose.serverId) return readRemote(compose.serverId, path);
	return existsSync(path) ? readFileSync(path, "utf8") : null;
};

const existingFiles = async (
	compose: Compose,
	dir: string,
	candidates: string[],
): Promise<string[]> => {
	const safe = candidates.filter(
		(c) => !posix.isAbsolute(c) && !posix.normalize(c).startsWith(".."),
	);
	if (!safe.length) return [];
	if (!compose.serverId) {
		return safe.filter((c) => existsSync(join(dir, c)));
	}
	const script = safe
		.map((c) => `[ -f ${quote([join(dir, c)])} ] && echo ${quote([c])}`)
		.join("; ");
	try {
		const { stdout } = await execAsyncRemote(
			compose.serverId,
			`${script}; true`,
		);
		return stdout.split("\n").filter(Boolean);
	} catch {
		return [];
	}
};

/**
 * The Compose file as Dokploy will deploy it (after an enabled patch), plus
 * the .env.example next to it. Null when the repository hasn't been fetched.
 */
export const readComposeSource = async (
	compose: Compose,
): Promise<ComposeSource | null> => {
	if (compose.sourceType === "raw") {
		return compose.composeFile ? { yaml: compose.composeFile } : null;
	}
	const path = getComposePath(compose);
	const patched = await applyComposeFilePatch(compose);
	const yaml = patched
		? stringify(patched, { lineWidth: 1000 })
		: await readFile(compose, path);
	if (!yaml) return null;
	const dir = dirname(path);
	for (const name of EXAMPLE_FILES) {
		const text = await readFile(compose, join(dir, name));
		if (text) return { yaml, envExample: text };
	}
	return { yaml };
};

/** Analyses the compose service's file, checking which env_file paths exist. */
export const analyzeComposeService = async (
	compose: Compose,
): Promise<ComposeAnalysis | null> => {
	const source = await readComposeSource(compose);
	if (!source) return null;
	const options = {
		envExample: source.envExample,
		composePath: compose.sourceType === "raw" ? undefined : compose.composePath,
	};
	const first = analyzeCompose(source.yaml, options);
	if (first.error) return first;
	const envFiles = [...new Set(first.services.flatMap((s) => s.envFile ?? []))];
	if (!envFiles.length) return first;
	const files =
		compose.sourceType === "raw"
			? []
			: await existingFiles(
					compose,
					dirname(getComposePath(compose)),
					envFiles,
				);
	return analyzeCompose(source.yaml, { ...options, files });
};
