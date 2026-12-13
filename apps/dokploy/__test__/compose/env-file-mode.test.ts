import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCreateEnvFileCommand } from "@dokploy/server/utils/builders/compose";
import { afterEach, describe, expect, it, vi } from "vitest";

const compose = (env: string) =>
	({
		appName: "envmode",
		composePath: "docker-compose.yml",
		env,
		randomize: false,
		suffix: "",
		serverId: null,
		environment: { project: { env: "" }, env: "" },
	}) as Parameters<typeof getCreateEnvFileCommand>[0];

describe("getCreateEnvFileCommand file mode", () => {
	it("restricts the file before writing the secrets into it", () => {
		const command = getCreateEnvFileCommand(compose("TOKEN=fake-value"));
		const chmod = command.indexOf("chmod 600 ");
		const write = command.indexOf("base64 -d > ");
		expect(chmod).toBeGreaterThan(-1);
		expect(write).toBeGreaterThan(chmod);
	});

	it("stops instead of writing the secrets when the file can't be restricted", () => {
		const command = getCreateEnvFileCommand(compose("TOKEN=fake-value"));
		expect(command).toMatch(/chmod 600 [^\n]+ \|\| \{[^}]*exit 1; \};/);
	});

	// File modes only mean something on a POSIX file system.
	describe.skipIf(process.platform === "win32")("on disk", () => {
		let dir = "";
		afterEach(() => {
			vi.unstubAllEnvs();
			if (dir) rmSync(dir, { recursive: true, force: true });
		});

		it("leaves an existing world-readable .env owner-only, with the content intact", async () => {
			dir = mkdtempSync(join(tmpdir(), "envmode-"));
			const { paths } = await import("@dokploy/server/constants");
			const codeDir = join(paths(false).COMPOSE_PATH, "envmode", "code");
			const command = getCreateEnvFileCommand(
				compose("TOKEN=fake-value\nOTHER=also-fake"),
			).replaceAll(codeDir, dir);
			const envFile = join(dir, ".env");
			writeFileSync(envFile, "OLD=1\n");
			chmodSync(envFile, 0o644);

			execFileSync("bash", ["-c", command]);

			expect(statSync(envFile).mode & 0o777).toBe(0o600);
			const content = readFileSync(envFile, "utf8");
			expect(content).toContain("TOKEN=");
			expect(content).toContain("fake-value");
			expect(content).not.toContain("OLD=1");
		});
	});
});
