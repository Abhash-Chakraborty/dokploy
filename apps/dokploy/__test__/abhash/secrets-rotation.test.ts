import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/db", () => ({ db: {} }));

import {
	decryptWithKeys,
	encryptWithKey,
} from "@dokploy/server/lib/encryption";
import {
	ENCRYPTED_COLUMNS,
	reencrypt,
} from "@dokploy/server/services/abhash/secrets/rotate-key";

describe("encryption key rotation", () => {
	const oldKey = randomBytes(32);
	const newKey = randomBytes(32);

	it("re-encrypts a value under the new key", () => {
		const stored = encryptWithKey("DATABASE_URL=postgres://x", oldKey);
		const next = reencrypt(stored, [oldKey], newKey);
		expect(next).not.toBeNull();
		expect(next).not.toBe(stored);
		expect(decryptWithKeys(next as string, [newKey])).toBe(
			"DATABASE_URL=postgres://x",
		);
		expect(decryptWithKeys(next as string, [oldKey])).toBeNull();
	});

	it("skips plain text and values already under the new key", () => {
		expect(reencrypt("plain", [oldKey], newKey)).toBeNull();
		expect(reencrypt("", [oldKey], newKey)).toBeNull();
		const done = encryptWithKey("v", newKey);
		expect(reencrypt(done, [oldKey], newKey)).toBeNull();
	});

	it("stops on a value no key can open", () => {
		const foreign = encryptWithKey("v", randomBytes(32));
		expect(() => reencrypt(foreign, [oldKey], newKey)).toThrow(
			/rotation stopped/,
		);
	});

	it("covers every encrypted env column", () => {
		const app = ENCRYPTED_COLUMNS.find((c) => c.table === "application");
		expect(app?.columns).toEqual(
			expect.arrayContaining([
				"env",
				"buildArgs",
				"buildSecrets",
				"previewEnv",
			]),
		);
		for (const table of ["compose", "project", "environment", "ssh-key"]) {
			expect(ENCRYPTED_COLUMNS.some((c) => c.table === table)).toBe(true);
		}
	});
});
