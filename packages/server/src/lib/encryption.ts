import {
	createCipheriv,
	createDecipheriv,
	createHmac,
	randomBytes,
} from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { paths } from "@dokploy/server/constants";
import { betterAuthSecret, HARDCODED_LEGACY_SECRET } from "./auth-secret";
import { encryptionSecret } from "./encryption-secret";

export const ENCRYPTION_KEY_BACKUP_FILE = "encryption.key";

const ENCRYPTION_PREFIX = "enc:v1:";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

const deriveKey = (secret: string) =>
	createHmac("sha256", secret).update("dokploy:db-encryption:v1").digest();

const derivedPrimaryKey = deriveKey(encryptionSecret ?? betterAuthSecret);

// Installs that adopt a dedicated ENCRYPTION_KEY still hold values encrypted
// with the auth-secret-derived key; keep it as a decrypt fallback so they
// lazily re-encrypt on the next write instead of becoming unreadable.
const derivedKeys = encryptionSecret
	? [derivedPrimaryKey, deriveKey(betterAuthSecret)]
	: [derivedPrimaryKey];

/**
 * Written by "Rotate encryption key": the first line is the key new values
 * are encrypted with, later lines decrypt only. Env-derived keys always stay
 * as decrypt fallbacks, since the secrets they come from don't change.
 */
export const ENCRYPTION_KEYRING_FILE = "encryption-keyring";

const keyringFilePath = () => {
	try {
		return join(paths().BASE_PATH, ENCRYPTION_KEYRING_FILE);
	} catch {
		return null;
	}
};

const parseKeyLines = (text: string) =>
	text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((hex) => Buffer.from(hex, "hex"))
		.filter((key) => key.length === 32);

let keyringMtime = -1;
let keyringKeys: Buffer[] = [];

const loadKeyring = () => {
	const file = keyringFilePath();
	if (!file) return keyringKeys;
	try {
		const mtime = statSync(file).mtimeMs;
		if (mtime !== keyringMtime) {
			keyringKeys = parseKeyLines(readFileSync(file, "utf8"));
			keyringMtime = mtime;
		}
	} catch {
		keyringKeys = [];
		keyringMtime = -1;
	}
	return keyringKeys;
};

const activeKey = () => loadKeyring()[0] ?? derivedPrimaryKey;

const uniqueKeys = (keys: Buffer[]) =>
	keys.filter((key, i) => keys.findIndex((other) => other.equals(key)) === i);

const ownKeys = () => uniqueKeys([...loadKeyring(), ...derivedKeys]);

// Values written before leaving the hardcoded secret; decrypt-only, and that secret is public anyway.
const legacyKey = deriveKey(HARDCODED_LEGACY_SECRET);
const legacyFallbackKeys = derivedKeys.some((key) => key.equals(legacyKey))
	? []
	: [legacyKey];

// Derived keys only — never the raw secrets. A leaked key can decrypt
// stored values, but the raw BETTER_AUTH_SECRET could also forge sessions.
export const exportEncryptionKeys = () =>
	ownKeys()
		.map((key) => key.toString("hex"))
		.join("\n");

let restoredKeys: Buffer[] | undefined;

// A backup created with "include encryption key" places the original
// server's keys at BASE_PATH when restored; use them as a last-resort
// decryption fallback so restored values keep working on the new server.
const loadRestoredKeys = (): Buffer[] => {
	if (restoredKeys?.length) {
		return restoredKeys;
	}
	try {
		const { BASE_PATH } = paths();
		const keys = readFileSync(
			join(BASE_PATH, ENCRYPTION_KEY_BACKUP_FILE),
			"utf8",
		)
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean)
			.map((hex) => Buffer.from(hex, "hex"))
			.filter(
				(key) => key.length === 32 && !ownKeys().some((own) => own.equals(key)),
			);
		if (keys.length) {
			restoredKeys = keys;
		}
	} catch {
		// No restored key file present.
	}
	return restoredKeys ?? [];
};

export const isEncrypted = (value: string) =>
	value.startsWith(ENCRYPTION_PREFIX);

export const encryptWithKey = (value: string, key: Buffer): string => {
	const iv = randomBytes(IV_LENGTH);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	const encrypted = Buffer.concat([
		cipher.update(value, "utf8"),
		cipher.final(),
	]);
	return `${ENCRYPTION_PREFIX}${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64")}`;
};

export const encryptValue = (value: string): string => {
	if (!value || isEncrypted(value)) {
		return value;
	}
	return encryptWithKey(value, activeKey());
};

export const decryptWithKeys = (
	value: string,
	keys: Buffer[],
): string | null => {
	const payload = Buffer.from(value.slice(ENCRYPTION_PREFIX.length), "base64");
	const iv = payload.subarray(0, IV_LENGTH);
	const authTag = payload.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
	const encrypted = payload.subarray(IV_LENGTH + AUTH_TAG_LENGTH);
	for (const key of keys) {
		try {
			const decipher = createDecipheriv("aes-256-gcm", key, iv);
			decipher.setAuthTag(authTag);
			return Buffer.concat([
				decipher.update(encrypted),
				decipher.final(),
			]).toString("utf8");
		} catch {
			// GCM auth failed for this key; try the next one.
		}
	}
	return null;
};

/** Every key this instance can decrypt with, newest first. */
export const decryptionKeyring = () => [
	...ownKeys(),
	...legacyFallbackKeys,
	...loadRestoredKeys(),
];

export const decryptValue = (value: string): string => {
	if (!value || !isEncrypted(value)) {
		return value;
	}
	const plain = decryptWithKeys(value, decryptionKeyring());
	if (plain !== null) return plain;
	throw new Error(
		"Failed to decrypt a stored secret. This usually means ENCRYPTION_KEY or BETTER_AUTH_SECRET changed after the value was encrypted.",
	);
};
