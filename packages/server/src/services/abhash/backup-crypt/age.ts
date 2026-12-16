import { quote } from "shell-quote";

/**
 * Shell pieces for backups encrypted with age. Dokploy holds only the public
 * key (a recipient), so it can lock a backup but never open one; opening
 * takes the secret key, which the person restoring pastes in for that one
 * run.
 */
export const AGE_SUFFIX = ".age";

/** First line of every binary age file. */
export const AGE_HEADER = "age-encryption.org/v1";

/** Key bundles sit beside web-server backups and end in .age too. */
const BUNDLE_SUFFIX = ".keys.age";

const IDENTITY = /^AGE-SECRET-KEY-1[0-9A-Z]{58}$/;
const RECIPIENT = /^age1[02-9ac-hj-np-z]{58}$/;

export const isAgeIdentity = (value: string) => IDENTITY.test(value.trim());

export const isAgeRecipient = (value: string) => RECIPIENT.test(value.trim());

/** A backup object locked with age, as opposed to its sealed key bundle. */
export const isSealedBackup = (name: string) =>
	name.endsWith(AGE_SUFFIX) && !name.endsWith(BUNDLE_SUFFIX);

export const sealedObjectPath = (
	objectPath: string,
	recipient: string | null | undefined,
) => (recipient ? `${objectPath}${AGE_SUFFIX}` : objectPath);

/** The name a backup had before it was sealed: "x.sql.gz.age" -> "x.sql.gz". */
export const unsealedName = (name: string) =>
	isSealedBackup(name) ? name.slice(0, -AGE_SUFFIX.length) : name;

export class WrongBackupKey extends Error {
	constructor() {
		super(
			"That key doesn't open this backup. Use the master key, or the destination's own key if it has one, and check you copied all of it, starting with AGE-SECRET-KEY-1.",
		);
		this.name = "WrongBackupKey";
	}
}

export class BackupKeyRequired extends Error {
	constructor() {
		super(
			"This backup is encrypted. Paste the key that opens it (it starts with AGE-SECRET-KEY-1) to continue.",
		);
		this.name = "BackupKeyRequired";
	}
}

/** Checks the pasted key before anything runs; returns it trimmed. */
export const requireBackupKey = (key: string | null | undefined) => {
	if (!key?.trim()) throw new BackupKeyRequired();
	if (!isAgeIdentity(key)) throw new WrongBackupKey();
	return key.trim();
};

/** Printed to stderr by the key check; the caller turns it into WrongBackupKey. */
export const WRONG_KEY_MARKER = "DOKPLOY_AGE_WRONG_KEY";

const KEY_VARIABLE = "DOKPLOY_AGE_KEY";

/**
 * Ubuntu and Debian ship age as a package. Installed the first time a server
 * needs it; a server that can't install it fails the backup with a reason
 * instead of uploading it unencrypted.
 */
export const ensureAgeCommand = [
	"if ! command -v age >/dev/null 2>&1; then",
	"\texport DEBIAN_FRONTEND=noninteractive",
	"\tapt-get install -y -q age >/dev/null 2>&1 || { apt-get update -q >/dev/null 2>&1 && apt-get install -y -q age >/dev/null 2>&1; } || true",
	"fi",
	'command -v age >/dev/null 2>&1 || { echo "age is not installed on this server and apt-get could not install it" >&2; exit 1; }',
].join("\n");

/** Pipe stage that encrypts stdin to one recipient. */
export const ageEncryptStage = (recipient: string) => {
	if (!isAgeRecipient(recipient)) {
		throw new Error("The backup recipient is not a valid age public key");
	}
	return `age -r ${quote([recipient.trim()])}`;
};

/**
 * Pipe stage that decrypts stdin. The key comes from a shell variable through
 * process substitution (a pipe, not a file), and printf is a bash builtin, so
 * the key never shows up in a process list or on disk.
 */
export const ageDecryptStage = `age -d -i <(printf '%s\\n' "$${KEY_VARIABLE}")`;

/**
 * Reads the key from the first line of stdin, then points stdin at /dev/null
 * so nothing later in the script (docker exec -i, for one) can read it.
 */
export const readKeyPrelude = [
	`IFS= read -r ${KEY_VARIABLE} || true`,
	"exec </dev/null",
	`[ -n "$${KEY_VARIABLE}" ] || { echo "No key was given" >&2; exit 64; }`,
].join("\n");

/**
 * Tries the key on the first few KB of the backup, which hold the age header.
 * A wrong key fails here, before a restore has touched anything; a right key
 * fails later on the cut-off payload, which is expected and ignored.
 */
export const wrongKeyCheck = (headCommand: string) =>
	[
		`DOKPLOY_AGE_CHECK=$(${headCommand} 2>/dev/null | ${ageDecryptStage} 2>&1 >/dev/null || true)`,
		`case "$DOKPLOY_AGE_CHECK" in *"no identity matched"*) echo ${WRONG_KEY_MARKER} >&2; exit 65;; esac`,
	].join("\n");

/** Everything a script that opens a sealed backup runs before its own work. */
export const sealedScriptPrelude = (headCommand?: string) =>
	[
		readKeyPrelude,
		ensureAgeCommand,
		...(headCommand ? [wrongKeyCheck(headCommand)] : []),
	].join("\n");

/** True when a failed script stopped at the key check. */
export const isWrongKeyFailure = (error: unknown) => {
	if (!error || typeof error !== "object") return false;
	const { message, stderr, stdout } = error as {
		message?: string;
		stderr?: string;
		stdout?: string;
	};
	return [message, stderr, stdout].some((text) =>
		text?.includes(WRONG_KEY_MARKER),
	);
};

/** Prints the start of a stored backup; enough for the age header. */
export const headCommand = (
	rcloneFlags: string[],
	remote: string,
	bytes = 4096,
) => `rclone cat --head ${bytes} ${rcloneFlags.join(" ")} ${quote([remote])}`;
