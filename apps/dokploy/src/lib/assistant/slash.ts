export interface SlashCommand {
	name: string;
	hint: string;
	/** Text sent to the model; `{rest}` is whatever follows the command. */
	prompt?: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
	{
		name: "deploy",
		hint: "Deploy a service",
		prompt:
			"Deploy {rest}. Find the service first, say what you're about to deploy, then deploy it and tell me how it went.",
	},
	{
		name: "logs",
		hint: "Read a service's recent logs",
		prompt:
			"Read the recent logs of {rest} and tell me what stands out: errors, restarts, slow requests.",
	},
	{
		name: "explain-ci",
		hint: "Explain the latest failed CI job",
		prompt:
			"Find the latest failed CI job{rest_for} and explain why it failed and how to fix it.",
	},
	{ name: "new", hint: "Start a new chat" },
];

/** Expands a leading slash command, or returns null when there isn't one. */
export const expandSlash = (
	text: string,
): { command: SlashCommand; prompt: string | null } | null => {
	const match = /^\/([a-z-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
	if (!match) return null;
	const command = SLASH_COMMANDS.find((entry) => entry.name === match[1]);
	if (!command) return null;
	const rest = (match[2] ?? "").trim();
	if (!command.prompt) return { command, prompt: null };
	return {
		command,
		prompt: command.prompt
			.replace("{rest_for}", rest ? ` for ${rest}` : "")
			.replace("{rest}", rest || "the service on this page"),
	};
};
