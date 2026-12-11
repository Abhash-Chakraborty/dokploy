import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildConnectScript,
	CONNECT_TOKEN_TTL_SECONDS,
	type ConnectTokenPayload,
	clearConnectFailure,
	createConnectToken,
	decodeConnectToken,
	getConnectFailure,
	recordConnectFailure,
	verifyConnectToken,
} from "@dokploy/server/services/server-connect";
import { describe, expect, it } from "vitest";

const NOW = 1_800_000_000_000;
const privateKey = "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END";
const base: ConnectTokenPayload = {
	sshKeyId: "Ab3_kX9-qL2mN8pR4sT6v",
	userId: "DTnRRRQ5dmjSQHSLchvagLhmKpTD9VNh",
	expiresAt: NOW / 1000 + CONNECT_TOKEN_TTL_SECONDS,
	serverType: "both",
	enableDockerCleanup: true,
};
const publicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample dokploy";
const registerUrl = "https://panel.example.com/api/connect/abc.def";

describe("join token", () => {
	it("lives for 30 minutes", () => {
		expect(CONNECT_TOKEN_TTL_SECONDS).toBe(30 * 60);
		const token = createConnectToken(base, privateKey);
		expect(verifyConnectToken(token, privateKey, NOW)).toBe("valid");
		expect(
			verifyConnectToken(token, privateKey, NOW + 29 * 60_000 + 59_000),
		).toBe("valid");
		expect(verifyConnectToken(token, privateKey, NOW + 30 * 60_000 + 1)).toBe(
			"expired",
		);
	});

	it("carries the sudo user and the role", () => {
		const token = createConnectToken(
			{ ...base, sshUser: "deploy" },
			privateKey,
		);
		expect(token.length).toBeLessThanOrEqual(110);
		expect(decodeConnectToken(token)).toEqual({ ...base, sshUser: "deploy" });
		expect(verifyConnectToken(token, privateKey, NOW)).toBe("valid");
	});

	it("leaves root out of the token", () => {
		const token = createConnectToken({ ...base, sshUser: "root" }, privateKey);
		expect(decodeConnectToken(token)).toEqual(base);
	});

	it("rejects a token whose user was swapped", () => {
		const token = createConnectToken(
			{ ...base, sshUser: "deploy" },
			privateKey,
		);
		const forged = token.replace("udeploy", "uattacker");
		expect(verifyConnectToken(forged, privateKey, NOW)).toBe("invalid");
		expect(decodeConnectToken(token.replace("udeploy", "uRoot"))).toBeNull();
	});
});

describe("join script", () => {
	const bashCheck = (script: string) => {
		const dir = mkdtempSync(join(tmpdir(), "join-"));
		const file = join(dir, "s.sh");
		writeFileSync(file, script);
		execFileSync("bash", ["-n", file]);
	};

	it("creates a sudo user and installs the key in its home", () => {
		const script = buildConnectScript({
			publicKey,
			registerUrl,
			sshUser: "deploy",
		});
		expect(script).toContain("useradd -m -s /bin/bash 'deploy'");
		expect(script).toContain("'deploy ALL=(ALL) NOPASSWD:ALL'");
		expect(script).toContain("visudo -cf");
		expect(script).toContain("chown -R 'deploy':");
		expect(script).not.toContain("home=/root");
		bashCheck(script);
	});

	it("keeps root as root", () => {
		const script = buildConnectScript({ publicKey, registerUrl });
		expect(script).toContain("home=/root");
		expect(script).not.toContain("useradd");
		expect(script).not.toContain("sudoers");
		bashCheck(script);
	});

	it("installs Docker only when the setup runs", () => {
		expect(buildConnectScript({ publicKey, registerUrl })).not.toContain(
			"get.docker.com",
		);
		const script = buildConnectScript({ publicKey, registerUrl, setup: true });
		expect(script).toContain("command -v docker");
		expect(script).toContain("https://get.docker.com");
		bashCheck(script);
	});

	it("reports failures back to the panel", () => {
		const script = buildConnectScript({ publicKey, registerUrl });
		expect(script).toContain(`'${registerUrl}?failed=true'`);
	});

	it("refuses a user name that could break out of the script", () => {
		expect(() =>
			buildConnectScript({ publicKey, registerUrl, sshUser: "x'; rm -rf /" }),
		).toThrow();
		expect(() =>
			buildConnectScript({ publicKey, registerUrl, sshUser: "Admin" }),
		).toThrow();
	});
});

describe("join failures", () => {
	it("keeps the latest message per command and clears it", () => {
		recordConnectFailure("key-a", "Docker did not install.", NOW);
		recordConnectFailure("key-a", "Could not create the user deploy.", NOW);
		expect(getConnectFailure("key-a")?.message).toBe(
			"Could not create the user deploy.",
		);
		clearConnectFailure("key-a");
		expect(getConnectFailure("key-a")).toBeNull();
	});

	it("strips control characters and long output", () => {
		recordConnectFailure("key-b", `\u001b[31mbad\u001b[0m ${"x".repeat(900)}`);
		const failure = getConnectFailure("key-b");
		expect(failure?.message.startsWith("[31mbad")).toBe(true);
		expect(failure?.message.length).toBe(500);
	});

	it("forgets failures from long-expired commands", () => {
		recordConnectFailure("key-old", "old", NOW);
		recordConnectFailure("key-new", "new", NOW + 2 * 60 * 60_000);
		expect(getConnectFailure("key-old")).toBeNull();
		expect(getConnectFailure("key-new")?.message).toBe("new");
	});
});
