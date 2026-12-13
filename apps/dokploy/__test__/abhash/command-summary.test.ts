import {
	failedCommandMessage,
	summarizeCommand,
} from "@dokploy/server/services/abhash/ssh/command-summary";
import { describe, expect, it, vi } from "vitest";

vi.mock("@dokploy/server/utils/process/execAsync", async (load) => ({
	...(await load<object>()),
	sleep: vi.fn(async () => {}),
}));

describe("failed command summary", () => {
	it("masks secrets in env assignments, flags, URLs and tokens", () => {
		const out = summarizeCommand(
			"DB_PASSWORD=hunter2 API_TOKEN='abc def' PORT=3000 docker login -p s3cret -u me registry && git clone https://me:tok@github.com/x/y ghp_abcdefghijklmnopqrstuvwxyz0123 && curl -H 'Authorization: Bearer xyz'",
			400,
		);
		expect(out).toContain("DB_PASSWORD=***");
		expect(out).toContain("API_TOKEN=***");
		expect(out).toContain("PORT=3000");
		expect(out).toContain("-p ***");
		expect(out).toContain("https://me:***@github.com");
		expect(out).toContain("Bearer ***");
		for (const secret of [
			"hunter2",
			"abc def",
			"s3cret",
			":tok@",
			"ghp_abc",
			"xyz",
		]) {
			expect(out).not.toContain(secret);
		}
	});

	it("collapses embedded files and keeps one line of about 200 characters", () => {
		const blob = "QUJD".repeat(200);
		const out = summarizeCommand(
			`echo '${blob}' | base64 -d > /etc/x.yml\nsystemctl restart x\n${"a ".repeat(300)}`,
		);
		expect(out).toContain("<800 chars>");
		expect(out).not.toContain("\n");
		expect(out.length).toBeLessThanOrEqual(200);
		expect(out.endsWith("…")).toBe(true);
	});

	it("names the exit code and the command", () => {
		expect(failedCommandMessage(1, "docker service update app")).toBe(
			"Remote command failed with exit code 1: docker service update app",
		);
	});
});

describe("Traefik start retry", () => {
	it("retries a port that is still held, then starts", async () => {
		const { startWithRetry } = await import(
			"@dokploy/server/setup/traefik-setup"
		);
		const start = vi
			.fn()
			.mockRejectedValueOnce(
				new Error("Bind for 0.0.0.0:443 failed: port is already allocated"),
			)
			.mockResolvedValueOnce(undefined);
		await startWithRetry({ start } as never, 4, 0);
		expect(start).toHaveBeenCalledTimes(2);
	});

	it("gives up on other errors at once, and after the last attempt", async () => {
		const { startWithRetry } = await import(
			"@dokploy/server/setup/traefik-setup"
		);
		const bad = vi.fn().mockRejectedValue(new Error("invalid mount config"));
		await expect(startWithRetry({ start: bad } as never, 4, 0)).rejects.toThrow(
			"invalid mount",
		);
		expect(bad).toHaveBeenCalledTimes(1);
		const busy = vi
			.fn()
			.mockRejectedValue(new Error("port is already allocated"));
		await expect(
			startWithRetry({ start: busy } as never, 3, 0),
		).rejects.toThrow("already allocated");
		expect(busy).toHaveBeenCalledTimes(3);
	});
});
