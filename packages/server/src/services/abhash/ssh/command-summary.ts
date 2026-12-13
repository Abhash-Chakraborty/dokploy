const SECRET_NAME =
	/(pass(word|wd)?|secret|token|api[_-]?key|private[_-]?key|credential|auth)/i;

/**
 * A failed command as it can safely appear in an error or a log line:
 * secrets masked, embedded files collapsed, one line, about 200 characters.
 */
export const summarizeCommand = (command: string, max = 200) => {
	const masked = command
		.replace(/\b[A-Za-z0-9+/]{64,}={0,2}/g, (blob) => `<${blob.length} chars>`)
		.replace(
			/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|xox[abpr]-[A-Za-z0-9-]{10,})/g,
			"***",
		)
		.replace(/(Bearer|Basic)\s+[^\s'"]+/gi, "$1 ***")
		.replace(/(:\/\/[^:/\s'"@]+:)[^@\s'"]+@/g, "$1***@")
		.replace(
			/\b([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|]+)/g,
			(match, name: string) => (SECRET_NAME.test(name) ? `${name}=***` : match),
		)
		.replace(
			/(--?(?:p|password|token|secret|api-key|key)(?:=|\s+))("[^"]*"|'[^']*'|[^\s;&|]+)/gi,
			"$1***",
		)
		.replace(/\s+/g, " ")
		.trim();
	return masked.length > max ? `${masked.slice(0, max - 1)}…` : masked;
};

export const failedCommandMessage = (
	code: number | null | undefined,
	command: string,
) =>
	`Remote command failed with exit code ${code ?? "unknown"}: ${summarizeCommand(command)}`;
