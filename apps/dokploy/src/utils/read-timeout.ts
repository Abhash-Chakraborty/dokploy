import { TRPCClientError } from "@trpc/client";

// A read that stalls on the network (seen behind Cloudflare over HTTP/3) would otherwise leave a page
// pending forever with nothing drawn, so a read gives up when the server hasn't answered at all within
// READ_STALL_MS. Reads are streamed, so the server answers at once and each query in a batch arrives
// when it's ready. Mutations such as deploys and cleanups may legitimately run long, so they keep the
// browser's own timeout.
//
// fetch() can't tell time spent queued in the browser from time spent waiting on the server: over plain
// HTTP/1.1 a page gets six connections per host, and a request behind six busy ones starts its stall
// timer while it waits for a free one. Slow Docker scans used to hold those connections for minutes.
// They now answer within about two seconds with their last result and the page polls, so connections
// free up quickly; the stall limit sits a little higher than the old 20 s to cover a queue behind a few
// two-second answers, and READ_MAX_MS no longer has to wait out a full scan.
export const READ_STALL_MS = 30_000;
// The prune preview still reads `docker system df -v` fresh (40 s or more on a host with large volumes).
export const READ_MAX_MS = 90_000;

/** True when a read was given up on by {@link fetchWithReadTimeout}. */
export const isReadTimeout = (error: unknown): boolean => {
	for (let current = error, depth = 0; current && depth < 4; depth++) {
		if ((current as { name?: unknown }).name === "TimeoutError") return true;
		current = (current as { cause?: unknown }).cause;
	}
	return false;
};

/**
 * React Query's retry rule. A read that timed out is tried once more: the server was already slow
 * once, and three more tries only queue more requests behind it. Other network failures (no HTTP
 * status) get three tries, and real server errors one.
 */
export const shouldRetryQuery = (
	failureCount: number,
	error: unknown,
): boolean => {
	if (isReadTimeout(error)) return failureCount < 1;
	return (
		failureCount <
		(error instanceof TRPCClientError && !error.data?.httpStatus ? 3 : 1)
	);
};

export const fetchWithReadTimeout: typeof fetch = async (input, init) => {
	if ((init?.method ?? "GET").toUpperCase() !== "GET")
		return fetch(input, init);
	const controller = new AbortController();
	const abort = (reason: string) =>
		controller.abort(new DOMException(reason, "TimeoutError"));
	const stall = setTimeout(
		() => abort("The server didn't answer in time."),
		READ_STALL_MS,
	);
	const cap = setTimeout(
		() => abort("The request took too long."),
		READ_MAX_MS,
	);
	const signal = init?.signal
		? AbortSignal.any([init.signal, controller.signal])
		: controller.signal;
	try {
		const response = await fetch(input, { ...init, signal });
		clearTimeout(stall);
		// The cap keeps running while the streamed body arrives; stop it once the body is read.
		return wrapBody(response, () => clearTimeout(cap));
	} catch (error) {
		clearTimeout(stall);
		clearTimeout(cap);
		throw error;
	}
};

/** The same response, calling `done` once its body has been read to the end, failed or cancelled. */
const wrapBody = (response: Response, done: () => void): Response => {
	if (!response.body) {
		done();
		return response;
	}
	const reader = response.body.getReader();
	const body = new ReadableStream<Uint8Array>({
		async pull(stream) {
			try {
				const { value, done: finished } = await reader.read();
				if (finished) {
					done();
					stream.close();
					return;
				}
				stream.enqueue(value);
			} catch (error) {
				done();
				stream.error(error);
			}
		},
		cancel(reason) {
			done();
			return reader.cancel(reason);
		},
	});
	return new Response(body, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
};
