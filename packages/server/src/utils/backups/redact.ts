// A shell word as produced by shell-quote: bare, 'single' or "double" quoted.
const SHELL_WORD = String.raw`(?:[^\s'"\\]|\\.|'[^']*'|"(?:[^"\\]|\\.)*")+`;

const ACCESS_KEY_PATTERN = new RegExp(
	`(--s3-access-key-id=)${SHELL_WORD}`,
	"g",
);
const SECRET_KEY_PATTERN = new RegExp(
	`(--s3-secret-access-key=)${SHELL_WORD}`,
	"g",
);
const CRYPT_PASSWORD_PATTERN = new RegExp(
	`(--crypt-password=)${SHELL_WORD}`,
	"g",
);

// An age secret key, in case one ever reaches an error message. age prints
// the key it was given when the key is malformed.
const AGE_SECRET_KEY_PATTERN = /AGE-SECRET-KEY-1[0-9A-Za-z]{20,}/g;

/**
 * Redacts S3 credentials from rclone command strings.
 *
 * Used to prevent credential leakage in structured logs and error output.
 * Matches the flag format produced by `getS3Credentials()`:
 *   --s3-access-key-id=VALUE  and  --s3-secret-access-key=VALUE (shell-quoted)
 */
export const redactRcloneCredentials = (command: string): string => {
	return command
		.replace(ACCESS_KEY_PATTERN, '$1"[REDACTED]"')
		.replace(SECRET_KEY_PATTERN, '$1"[REDACTED]"')
		.replace(CRYPT_PASSWORD_PATTERN, '$1"[REDACTED]"')
		.replace(AGE_SECRET_KEY_PATTERN, "[REDACTED]");
};
