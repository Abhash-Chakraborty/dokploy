import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const exec = vi.hoisted(() => ({
	local: vi.fn(),
	remote: vi.fn(),
}));

vi.mock("@dokploy/server/utils/process/execAsync", () => ({
	execAsync: exec.local,
	execAsyncRemote: exec.remote,
}));

import {
	DISK_USAGE_TTL_MS,
	forgetDockerOutput,
	SYSTEM_DF_VERBOSE,
	sharedDockerOutput,
} from "@dokploy/server/utils/docker/disk-usage-cache";

/** A command that finishes only when the test says so. */
const pending = () => {
	let finish!: (stdout: string) => void;
	const promise = new Promise<{ stdout: string; stderr: string }>((resolve) => {
		finish = (stdout) => resolve({ stdout, stderr: "" });
	});
	return { promise, finish };
};

describe("sharedDockerOutput", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		exec.local.mockReset();
		exec.remote.mockReset();
		forgetDockerOutput(null);
		forgetDockerOutput("srv-1");
		forgetDockerOutput("srv-2");
	});
	afterEach(() => vi.useRealTimers());

	it("runs one scan for callers that ask at the same time", async () => {
		const run = pending();
		exec.remote.mockReturnValueOnce(run.promise);

		const first = sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		const second = sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		const preview = sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE, 0);
		run.finish("df-output");

		await expect(Promise.all([first, second, preview])).resolves.toEqual([
			"df-output",
			"df-output",
			"df-output",
		]);
		expect(exec.remote).toHaveBeenCalledTimes(1);
		expect(exec.remote).toHaveBeenCalledWith("srv-1", SYSTEM_DF_VERBOSE);
	});

	it("reuses a recent result, and scans again once it is too old", async () => {
		exec.remote.mockResolvedValueOnce({ stdout: "first", stderr: "" });
		exec.remote.mockResolvedValueOnce({ stdout: "second", stderr: "" });

		await expect(sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE)).resolves.toBe(
			"first",
		);
		vi.advanceTimersByTime(DISK_USAGE_TTL_MS - 1);
		await expect(sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE)).resolves.toBe(
			"first",
		);
		vi.advanceTimersByTime(2);
		await expect(sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE)).resolves.toBe(
			"second",
		);
		expect(exec.remote).toHaveBeenCalledTimes(2);
	});

	it("never reuses an older result when maxAge is 0", async () => {
		exec.remote.mockResolvedValueOnce({ stdout: "before", stderr: "" });
		exec.remote.mockResolvedValueOnce({ stdout: "after", stderr: "" });

		await sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		await expect(
			sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE, 0),
		).resolves.toBe("after");
	});

	it("keeps servers apart and runs the host locally", async () => {
		exec.remote.mockResolvedValue({ stdout: "remote", stderr: "" });
		exec.local.mockResolvedValue({ stdout: "local", stderr: "" });

		await expect(sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE)).resolves.toBe(
			"remote",
		);
		await expect(sharedDockerOutput("srv-2", SYSTEM_DF_VERBOSE)).resolves.toBe(
			"remote",
		);
		await expect(sharedDockerOutput(null, SYSTEM_DF_VERBOSE)).resolves.toBe(
			"local",
		);
		expect(exec.remote).toHaveBeenCalledTimes(2);
		expect(exec.local).toHaveBeenCalledWith(SYSTEM_DF_VERBOSE);
	});

	it("forgets a server's results after a cleanup", async () => {
		exec.remote.mockResolvedValueOnce({ stdout: "full", stderr: "" });
		exec.remote.mockResolvedValueOnce({ stdout: "cleaned", stderr: "" });

		await sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		forgetDockerOutput("srv-1");
		await expect(sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE)).resolves.toBe(
			"cleaned",
		);
	});

	it("does not remember a failed scan, so the next caller retries", async () => {
		exec.remote.mockRejectedValueOnce(new Error("ssh closed"));
		exec.remote.mockResolvedValueOnce({ stdout: "ok", stderr: "" });

		await expect(
			sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE),
		).rejects.toThrow("ssh closed");
		await expect(sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE)).resolves.toBe(
			"ok",
		);
	});
});
