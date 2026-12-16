import { spawn } from "node:child_process";
import { ExecError } from "../../../utils/process/ExecError";
import { execAsyncRemote } from "../../../utils/process/execAsync";
import { quoteForShell } from "../ssh/elevate";
import { isWrongKeyFailure, sealedScriptPrelude, WrongBackupKey } from "./age";

type Output = { stdout: string; stderr: string };

const runLocalBash = (
	script: string,
	input: string | undefined,
	onData?: (data: string) => void,
) =>
	new Promise<Output>((resolve, reject) => {
		const child = spawn("bash", ["-c", script], {
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString();
			onData?.(chunk.toString());
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
			onData?.(chunk.toString());
		});
		child.on("error", reject);
		child.on("close", (code) => {
			if (code === 0) {
				resolve({ stdout, stderr });
				return;
			}
			reject(
				new ExecError(`Command failed with exit code ${code}`, {
					command: script,
					stdout,
					stderr,
					exitCode: code ?? undefined,
				}),
			);
		});
		child.stdin.on("error", () => {});
		child.stdin.end(input ?? "");
	});

/**
 * Runs a bash script here or on a server. With a secret, the secret is the
 * script's first line of stdin: over SSH that is the channel's stdin, so it
 * is never part of a command line and never written to disk on either side.
 */
export const runBashScript = async ({
	serverId,
	script,
	secret,
	onData,
}: {
	serverId?: string | null;
	script: string;
	secret?: string | null;
	onData?: (data: string) => void;
}): Promise<Output> => {
	const input = secret ? `${secret}\n` : undefined;
	try {
		if (serverId) {
			return await execAsyncRemote(
				serverId,
				`bash -c ${quoteForShell(script)}`,
				onData,
				input,
			);
		}
		return await runLocalBash(script, input, onData);
	} catch (error) {
		if (isWrongKeyFailure(error)) throw new WrongBackupKey();
		throw error;
	}
};

/** Opens a sealed backup: reads the key, makes sure age exists, tries the key, then runs. */
export const runSealedScript = ({
	serverId,
	script,
	key,
	head,
	onData,
}: {
	serverId?: string | null;
	script: string;
	key: string;
	head?: string;
	onData?: (data: string) => void;
}) =>
	runBashScript({
		serverId,
		script: `${sealedScriptPrelude(head)}\n${script}`,
		secret: key,
		onData,
	});
