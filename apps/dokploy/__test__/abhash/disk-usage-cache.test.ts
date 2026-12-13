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
	dfBytes,
	dfSize,
	FAILED_SCAN_HOLD_MS,
	forgetDockerOutput,
	PEEK_WAIT_MS,
	peekDockerOutput,
	SHARED_SCAN_MAX_MS,
	SYSTEM_DF_VERBOSE,
	sharedDockerOutput,
} from "@dokploy/server/utils/docker/disk-usage-cache";
import { diskUsageFromVerbose } from "@dokploy/server/utils/docker/utils";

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
		expect(exec.remote).toHaveBeenCalledWith(
			"srv-1",
			expect.stringContaining(
				Buffer.from(SYSTEM_DF_VERBOSE).toString("base64"),
			),
		);
		expect(exec.remote.mock.calls[0]?.[1]).toMatch(/\| timeout \d+ sh$/);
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
		expect(exec.local).toHaveBeenCalledWith(
			SYSTEM_DF_VERBOSE,
			expect.objectContaining({ maxBuffer: 64 * 1024 * 1024 }),
		);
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

	it("gives up on a scan that hangs, and the next caller starts a fresh one", async () => {
		const hung = pending();
		exec.remote.mockReturnValueOnce(hung.promise);
		exec.remote.mockResolvedValueOnce({ stdout: "fresh", stderr: "" });

		const first = sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		const outcome = expect(first).rejects.toThrow("didn't answer");
		await vi.advanceTimersByTimeAsync(SHARED_SCAN_MAX_MS + 1);
		await outcome;

		await expect(sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE)).resolves.toBe(
			"fresh",
		);
		expect(exec.remote).toHaveBeenCalledTimes(2);
		// The hung scan finishing late changes nothing.
		hung.finish("late");
		await vi.advanceTimersByTimeAsync(1);
		await expect(sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE)).resolves.toBe(
			"fresh",
		);
	});

	it("doesn't keep numbers from a scan that started before a cleanup", async () => {
		const before = pending();
		exec.remote.mockReturnValueOnce(before.promise);
		exec.remote.mockResolvedValueOnce({ stdout: "after", stderr: "" });

		const early = sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		forgetDockerOutput("srv-1");
		// A caller after the cleanup doesn't join the old scan.
		const late = sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		before.finish("before");

		await expect(early).resolves.toBe("before");
		await expect(late).resolves.toBe("after");
		await expect(sharedDockerOutput("srv-1", SYSTEM_DF_VERBOSE)).resolves.toBe(
			"after",
		);
		expect(exec.remote).toHaveBeenCalledTimes(2);
	});
});

describe("peekDockerOutput", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		exec.local.mockReset();
		exec.remote.mockReset();
		forgetDockerOutput("srv-1");
	});
	afterEach(() => vi.useRealTimers());

	it("answers within the wait with nothing yet, and one scan keeps running", async () => {
		const run = pending();
		exec.remote.mockReturnValueOnce(run.promise);

		const first = peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		await vi.advanceTimersByTimeAsync(PEEK_WAIT_MS);
		await expect(first).resolves.toEqual({
			stdout: null,
			scanning: true,
			at: null,
		});

		// A poll while the scan runs joins it instead of starting another.
		const poll = peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		await vi.advanceTimersByTimeAsync(PEEK_WAIT_MS);
		await expect(poll).resolves.toMatchObject({ scanning: true });
		expect(exec.remote).toHaveBeenCalledTimes(1);

		run.finish("df-output");
		await vi.advanceTimersByTimeAsync(1);
		await expect(
			peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE),
		).resolves.toMatchObject({ stdout: "df-output", scanning: false });
		expect(exec.remote).toHaveBeenCalledTimes(1);
	});

	it("returns a fast scan's result without making the caller poll", async () => {
		exec.remote.mockResolvedValueOnce({ stdout: "quick", stderr: "" });
		await expect(
			peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE),
		).resolves.toMatchObject({ stdout: "quick", scanning: false });
	});

	it("returns the stale result at once and refreshes it in the background", async () => {
		exec.remote.mockResolvedValueOnce({ stdout: "old", stderr: "" });
		await peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		await vi.advanceTimersByTimeAsync(DISK_USAGE_TTL_MS + 1);

		const run = pending();
		exec.remote.mockReturnValueOnce(run.promise);
		const stale = peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		await vi.advanceTimersByTimeAsync(PEEK_WAIT_MS);
		await expect(stale).resolves.toMatchObject({
			stdout: "old",
			scanning: true,
		});

		run.finish("new");
		await vi.advanceTimersByTimeAsync(1);
		await expect(
			peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE),
		).resolves.toMatchObject({ stdout: "new", scanning: false });
		expect(exec.remote).toHaveBeenCalledTimes(2);
	});

	it("keeps the stale result when a refresh fails", async () => {
		exec.remote.mockResolvedValueOnce({ stdout: "old", stderr: "" });
		await peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		await vi.advanceTimersByTimeAsync(DISK_USAGE_TTL_MS + 1);

		exec.remote.mockRejectedValueOnce(new Error("ssh closed"));
		await expect(
			peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE),
		).resolves.toMatchObject({ stdout: "old", scanning: false });
	});

	it("reports a failure with nothing cached, and doesn't rescan on every poll", async () => {
		exec.remote.mockRejectedValueOnce(new Error("ssh closed"));
		await expect(peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE)).rejects.toThrow(
			"ssh closed",
		);
		await expect(peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE)).rejects.toThrow(
			"ssh closed",
		);
		expect(exec.remote).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(FAILED_SCAN_HOLD_MS + 1);
		exec.remote.mockResolvedValueOnce({ stdout: "back", stderr: "" });
		await expect(
			peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE),
		).resolves.toMatchObject({ stdout: "back" });
	});

	it("drops the cached result on forget, and a scan from before can't put it back", async () => {
		exec.remote.mockResolvedValueOnce({ stdout: "full", stderr: "" });
		await peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		await vi.advanceTimersByTimeAsync(DISK_USAGE_TTL_MS + 1);

		const before = pending();
		exec.remote.mockReturnValueOnce(before.promise);
		const refresh = peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		await vi.advanceTimersByTimeAsync(PEEK_WAIT_MS);
		await refresh;

		forgetDockerOutput("srv-1");
		before.finish("stale");
		await vi.advanceTimersByTimeAsync(1);

		const after = pending();
		exec.remote.mockReturnValueOnce(after.promise);
		const next = peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE);
		await vi.advanceTimersByTimeAsync(PEEK_WAIT_MS);
		await expect(next).resolves.toEqual({
			stdout: null,
			scanning: true,
			at: null,
		});
		after.finish("cleaned");
		await vi.advanceTimersByTimeAsync(1);
		await expect(
			peekDockerOutput("srv-1", SYSTEM_DF_VERBOSE),
		).resolves.toMatchObject({ stdout: "cleaned", scanning: false });
	});

	it("keeps a result for as long as the caller's maxAge", async () => {
		exec.remote.mockResolvedValueOnce({ stdout: "logs", stderr: "" });
		await peekDockerOutput("srv-1", "scan-logs", { maxAgeMs: 5 * 60_000 });
		await vi.advanceTimersByTimeAsync(4 * 60_000);
		await expect(
			peekDockerOutput("srv-1", "scan-logs", { maxAgeMs: 5 * 60_000 }),
		).resolves.toMatchObject({ stdout: "logs", scanning: false });
		expect(exec.remote).toHaveBeenCalledTimes(1);
	});
});

describe("diskUsageFromVerbose", () => {
	const verbose = JSON.stringify({
		Images: [
			{
				Containers: "1",
				Size: "1.25GB",
				SharedSize: "972.7MB",
				UniqueSize: "277.3MB",
			},
			{
				Containers: "2",
				Size: "1.1GB",
				SharedSize: "972.7MB",
				UniqueSize: "127.3MB",
			},
			{ Containers: "0", Size: "300MB", SharedSize: "0B", UniqueSize: "300MB" },
		],
		Containers: [
			{ State: "running", Size: "41kB (virtual 1.25GB)" },
			{ State: "exited", Size: "81.92kB" },
		],
		Volumes: [
			{ Links: "1", Size: "2.3GB" },
			{ Links: "0", Size: "1.066GB" },
		],
		BuildCache: [
			{ InUse: "true", Shared: "false", Size: "10MB" },
			{ InUse: "false", Shared: "false", Size: "30MB" },
			{ InUse: "false", Shared: "true", Size: "5MB" },
		],
	});

	it("works out the plain df totals the way the Docker CLI does", () => {
		expect(diskUsageFromVerbose(verbose)).toEqual([
			{
				type: "Images",
				totalCount: 3,
				active: 2,
				size: "1.677GB",
				reclaimable: "300MB (17%)",
				sizeBytes: 1_677_300_000,
			},
			{
				type: "Containers",
				totalCount: 2,
				active: 1,
				size: "122.9kB",
				reclaimable: "81.92kB (66%)",
				sizeBytes: 122_920,
			},
			{
				type: "Local Volumes",
				totalCount: 2,
				active: 1,
				size: "3.366GB",
				reclaimable: "1.066GB (31%)",
				sizeBytes: 3_366_000_000,
			},
			{
				type: "Build Cache",
				totalCount: 3,
				active: 1,
				size: "40MB",
				reclaimable: "30MB (75%)",
				sizeBytes: 40_000_000,
			},
		]);
	});

	it("reports zeros for an empty host", () => {
		expect(diskUsageFromVerbose("{}").map((item) => item.size)).toEqual([
			"0B",
			"0B",
			"0B",
			"0B",
		]);
		expect(diskUsageFromVerbose("{}")[0]?.reclaimable).toBe("0B");
	});

	it("reads and prints Docker's decimal sizes", () => {
		expect(dfBytes("12kB (virtual 180MB)")).toBe(12_000);
		expect(dfBytes("N/A")).toBe(0);
		expect(dfSize(20_250_000_000)).toBe("20.25GB");
		expect(dfSize(999)).toBe("999B");
	});
});
