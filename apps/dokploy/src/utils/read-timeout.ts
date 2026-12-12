// A read that stalls on the network (seen behind Cloudflare over HTTP/3) would otherwise leave a page
// pending forever with nothing drawn, so a read gives up when the server hasn't answered at all within
// READ_STALL_MS. That limit covers only the wait for the response to start: reads are streamed, so the
// server answers at once and each query in a batch arrives when it's ready. A read that is merely slow
// (docker system df on a server with large volumes takes 40 s or more) keeps going up to READ_MAX_MS.
// Mutations such as deploys and cleanups may legitimately run long, so they keep the browser's own timeout.
export const READ_STALL_MS = 20_000;
export const READ_MAX_MS = 5 * 60_000;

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
