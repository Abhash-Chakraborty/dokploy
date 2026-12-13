import { TRPCClientError } from "@trpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	pollWhileScanning,
	SCAN_POLL_MS,
} from "@/components/abhash/docker/scan-status";
import {
	fetchWithReadTimeout,
	READ_MAX_MS,
	READ_STALL_MS,
	shouldRetryQuery,
} from "@/utils/read-timeout";

type Call = {
	signal: AbortSignal;
	respond: (body: ReadableStream<Uint8Array>) => void;
};

/** A fake fetch whose response only starts when the test says so. */
const installFetch = () => {
	const calls: Call[] = [];
	const fake = vi.fn(
		(_input: RequestInfo | URL, init?: RequestInit) =>
			new Promise<Response>((resolve, reject) => {
				const signal = init?.signal as AbortSignal;
				signal?.addEventListener("abort", () => reject(signal.reason));
				calls.push({
					signal,
					respond: (body) => resolve(new Response(body, { status: 200 })),
				});
			}),
	);
	vi.stubGlobal("fetch", fake);
	return { calls, fake };
};

/** A body the test feeds chunk by chunk. */
const controlledBody = () => {
	let push!: (text: string) => void;
	let end!: () => void;
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			push = (text) => controller.enqueue(new TextEncoder().encode(text));
			end = () => controller.close();
		},
	});
	return { body, push: (t: string) => push(t), end: () => end() };
};

describe("fetchWithReadTimeout", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("gives up on a read when the server doesn't answer at all", async () => {
		const { calls } = installFetch();
		const read = fetchWithReadTimeout("/api/trpc/x", { method: "GET" });
		const outcome = expect(read).rejects.toMatchObject({
			name: "TimeoutError",
		});
		await vi.advanceTimersByTimeAsync(READ_STALL_MS + 1);
		await outcome;
		expect(calls[0]?.signal.aborted).toBe(true);
	});

	it("lets a streamed read that is slow but answering run past the stall limit", async () => {
		const { calls } = installFetch();
		const read = fetchWithReadTimeout("/api/trpc/x", { method: "GET" });
		const stream = controlledBody();
		await vi.advanceTimersByTimeAsync(100);
		calls[0]?.respond(stream.body);
		const response = await read;

		const text = response.text();
		stream.push('{"fast":1}\n');
		// A slow query answers long after the stall limit.
		await vi.advanceTimersByTimeAsync(READ_STALL_MS * 2);
		stream.push('{"slow":2}\n');
		stream.end();

		await expect(text).resolves.toBe('{"fast":1}\n{"slow":2}\n');
		expect(calls[0]?.signal.aborted).toBe(false);
	});

	it("still stops a read whose body never finishes", async () => {
		const { calls } = installFetch();
		const read = fetchWithReadTimeout("/api/trpc/x", { method: "GET" });
		const stream = controlledBody();
		calls[0]?.respond(stream.body);
		await read;

		await vi.advanceTimersByTimeAsync(READ_MAX_MS + 1);
		expect(calls[0]?.signal.aborted).toBe(true);
		expect((calls[0]?.signal.reason as DOMException).name).toBe("TimeoutError");
	});

	it("clears its timers once the body is read, so nothing aborts later", async () => {
		const { calls } = installFetch();
		const read = fetchWithReadTimeout("/api/trpc/x", { method: "GET" });
		const stream = controlledBody();
		calls[0]?.respond(stream.body);
		const response = await read;
		const text = response.text();
		stream.push("done");
		stream.end();
		await text;

		await vi.advanceTimersByTimeAsync(READ_MAX_MS * 2);
		expect(calls[0]?.signal.aborted).toBe(false);
	});

	it("respects a caller's own abort", async () => {
		const { calls } = installFetch();
		const caller = new AbortController();
		const read = fetchWithReadTimeout("/api/trpc/x", {
			method: "GET",
			signal: caller.signal,
		});
		const outcome = expect(read).rejects.toBeDefined();
		caller.abort();
		await outcome;
		expect(calls[0]?.signal.aborted).toBe(true);
	});

	it("leaves mutations to the browser's own timeout", async () => {
		const { calls, fake } = installFetch();
		const write = fetchWithReadTimeout("/api/trpc/x", { method: "POST" });
		await vi.advanceTimersByTimeAsync(READ_MAX_MS * 2);
		expect(calls[0]?.signal).toBeUndefined();
		expect(fake).toHaveBeenCalledWith("/api/trpc/x", { method: "POST" });
		calls[0]?.respond(new ReadableStream());
		await expect(write).resolves.toBeInstanceOf(Response);
	});
});

describe("shouldRetryQuery", () => {
	const timeout = TRPCClientError.from(
		new DOMException("The server didn't answer in time.", "TimeoutError"),
	);
	const network = TRPCClientError.from(new TypeError("Failed to fetch"));

	it("tries a timed-out read only once more", () => {
		expect(shouldRetryQuery(0, timeout)).toBe(true);
		expect(shouldRetryQuery(1, timeout)).toBe(false);
	});

	it("gives other network failures three tries and server errors one", () => {
		expect(shouldRetryQuery(2, network)).toBe(true);
		expect(shouldRetryQuery(3, network)).toBe(false);
		expect(shouldRetryQuery(0, new Error("boom"))).toBe(true);
		expect(shouldRetryQuery(1, new Error("boom"))).toBe(false);
	});
});

describe("pollWhileScanning", () => {
	it("polls only while the server says a scan is running", () => {
		expect(pollWhileScanning({ state: { data: { scanning: true } } })).toBe(
			SCAN_POLL_MS,
		);
		expect(pollWhileScanning({ state: { data: { scanning: false } } })).toBe(
			false,
		);
		expect(pollWhileScanning({ state: { data: undefined } })).toBe(false);
	});
});
