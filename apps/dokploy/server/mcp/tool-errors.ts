const RIGHT_LABELS: Record<string, string> = {
	project: "projects",
	environment: "environments",
	service: "services",
	deployment: "deployments",
	domain: "domains",
	volume: "volumes and mounts",
	envVars: "service variables",
	projectEnvVars: "project variables",
	environmentEnvVars: "environment variables",
	dnsProvider: "DNS providers",
	gitProviders: "Git providers",
	server: "servers",
	logs: "logs",
	monitoring: "monitoring",
	backup: "backups",
};

const ACCESS_WORDS =
	/permission|not authorized|don't have access|not allowed|access denied/i;

const errorCode = (error: unknown) =>
	error && typeof error === "object" && "code" in error
		? String((error as { code: unknown }).code)
		: undefined;

const zodIssues = (message: string) => {
	if (!message.startsWith("[")) return null;
	try {
		const issues = JSON.parse(message) as {
			path?: (string | number)[];
			message?: string;
		}[];
		if (!Array.isArray(issues) || issues.length === 0) return null;
		return issues
			.map((issue) =>
				issue.path?.length
					? `${issue.path.join(".")}: ${issue.message}`
					: issue.message,
			)
			.join("; ");
	} catch {
		return null;
	}
};

const describeRight = (right: string) => {
	const [resource = "", action = ""] = right.split(":");
	const label = RIGHT_LABELS[resource] ?? resource;
	return `"${right}" (${action} ${label})`;
};

/**
 * Turns a refused tRPC call into text an agent can act on: which right is
 * missing and who can grant it, instead of a bare FORBIDDEN that reads like
 * a bug and invites retries.
 */
export const toolErrorMessage = (error: unknown, needs?: string) => {
	const message =
		error instanceof Error
			? error.message
			: typeof error === "string"
				? error
				: "The tool failed with an unknown error.";
	const code = errorCode(error);

	if (code === "BAD_REQUEST") {
		const issues = zodIssues(message);
		if (issues) return `Invalid input: ${issues}`;
	}

	if (message === "SENSITIVE_VERIFICATION_REQUIRED") {
		return "Refused: this action needs a recent sign-in confirmation, which an API key can't give. Ask a person to do it in the dashboard.";
	}

	const keyPolicy =
		/^(This key |This agent is paused|Agents may not call )/.test(message);
	if (keyPolicy) {
		return `Refused by the API key's own policy: ${message}. The key's owner or an admin can change the policy under Settings > Agents or the key's settings.`;
	}

	const refused =
		code === "UNAUTHORIZED" ||
		code === "FORBIDDEN" ||
		ACCESS_WORDS.test(message);
	if (!refused) return message;

	const gap = message.match(
		/\b([a-zA-Z]+):(read|create|update|delete|write|reveal|cancel|restore|terminal)\b/,
	);
	const right = gap ? `${gap[1]}:${gap[2]}` : needs;
	const grant =
		"An organization owner or admin can grant it under Settings > Users, or a project admin on the project's access settings, if the role allows; retrying won't help until then.";
	if (right) {
		return `Refused: ${message}. Your access is missing the ${describeRight(right)} right on this resource. ${grant}`;
	}
	return `Refused: ${message}. Your role doesn't cover this resource. ${grant}`;
};
