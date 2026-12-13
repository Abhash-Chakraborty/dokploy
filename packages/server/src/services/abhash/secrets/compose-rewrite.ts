export type HeldSource = "composeFile" | "buildArgs" | "command" | "env";
export type MoveTarget = "env" | "vault";

export const VARIABLE_NAME = /^[A-Z_][A-Z0-9_]{0,127}$/;

export const vaultReference = (name: string) => `\${{secret.${name}}}`;

export const replaceLiteral = (
	text: string,
	value: string,
	replacement: string,
) => {
	const parts = text.split(value);
	return { after: parts.join(replacement), count: parts.length - 1 };
};

/** Targets a held text can move to: build args and env values only reach the Vault. */
export const targetsFor = (source: HeldSource): MoveTarget[] =>
	source === "composeFile" || source === "command"
		? ["env", "vault"]
		: ["vault"];

/**
 * What replaces the literal in the held text. Compose files and commands read
 * `${NAME}` from the service env; build args and env values can only point at
 * a Vault secret, since build args don't see the service env.
 */
export const referenceFor = (source: HeldSource, name: string) =>
	source === "composeFile" || source === "command"
		? `\${${name}}`
		: vaultReference(name);

export const envLine = (name: string, value: string) => {
	if (!/[\s#"'`\\]/.test(value)) return `${name}=${value}`;
	// dotenv expands \n inside double quotes only, so single quotes come first.
	const quote = !value.includes("'")
		? "'"
		: !value.includes('"') && !value.includes("\\")
			? '"'
			: "`";
	return `${name}=${quote}${value}${quote}`;
};

// dotenv, which deploys use, also reads `KEY: value`.
const ENV_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)(?:\s*=|:\s)/;

export const envHasVariable = (env: string, name: string) =>
	env.split("\n").some((line) => ENV_LINE.exec(line)?.[1] === name);

/** Sets NAME in env text, replacing an existing single-line entry or appending one. */
export const setEnvVariable = (env: string, name: string, value: string) => {
	const line = envLine(name, value);
	const lines = env ? env.split("\n") : [];
	const index = lines.findIndex((l) => ENV_LINE.exec(l)?.[1] === name);
	if (index >= 0) {
		lines[index] = line;
		return lines.join("\n");
	}
	const trimmed = env.replace(/\n+$/, "");
	return trimmed ? `${trimmed}\n${line}` : line;
};

export type HeldMove = {
	source: HeldSource;
	before: string;
	after: string;
	count: number;
	reference: string;
	envEntry: { name: string; value: string } | null;
	secret: { name: string; value: string } | null;
};

/**
 * Plans moving a literal out of text Dokploy holds. For the env target the
 * value lands in the service env; for the Vault target it becomes a secret
 * and the env (or the held text itself) points at it.
 */
export const planHeldMove = (input: {
	source: HeldSource;
	text: string;
	value: string;
	name: string;
	target: MoveTarget;
}): HeldMove => {
	const { source, text, value, name, target } = input;
	if (!VARIABLE_NAME.test(name)) {
		throw new Error("Use capital letters, digits and underscores for the name");
	}
	if (!targetsFor(source).includes(target)) {
		throw new Error("This value can only move to the Vault");
	}
	const reference = referenceFor(source, name);
	const { after, count } = replaceLiteral(text, value, reference);
	if (count === 0) throw new Error("The value is no longer in this text");
	const readsEnv = source === "composeFile" || source === "command";
	return {
		source,
		before: text,
		after,
		count,
		reference,
		envEntry: readsEnv
			? { name, value: target === "vault" ? vaultReference(name) : value }
			: null,
		secret: target === "vault" ? { name, value } : null,
	};
};

/** Hides a literal before text is shown, so a diff never carries the secret. */
export const maskLiteral = (text: string, value: string, preview: string) =>
	text.split(value).join(preview);
