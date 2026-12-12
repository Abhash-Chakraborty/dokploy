import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createTRPCClient, httpBatchStreamLink } from "@trpc/client";
import { initTRPC } from "@trpc/server";
import { nodeHTTPRequestHandler } from "@trpc/server/adapters/node-http";
import superjson from "superjson";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchWithReadTimeout } from "@/utils/read-timeout";

// The same adapter and link pair the dashboard uses: a slow query in a batch
// must not hold up the fast one, and the response must start before the slow
// query is done, or the read's stall limit would still cover the whole batch.
const t = initTRPC.create({ transformer: superjson });
const SLOW_MS = 600;
const router = t.router({
	fast: t.procedure.query(() => "fast"),
	slow: t.procedure.query(
		() =>
			new Promise<string>((resolve) =>
				setTimeout(() => resolve("slow"), SLOW_MS),
			),
	),
});

let server: Server;
let url: string;
let headersAfterMs: number[] = [];

beforeAll(async () => {
	server = createServer((req, res) => {
		const path =
			(req.url ?? "").replace(/^\/api\/trpc\/?/, "").split("?")[0] ?? "";
		const started = Date.now();
		const writeHead = res.writeHead.bind(res);
		res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
			headersAfterMs.push(Date.now() - started);
			return writeHead(...args);
		}) as typeof res.writeHead;
		void nodeHTTPRequestHandler({
			router,
			createContext: () => ({}),
			req,
			res,
			path,
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/trpc`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe("streamed batch reads", () => {
	it("answers the fast query first and starts the response at once", async () => {
		headersAfterMs = [];
		const client = createTRPCClient<typeof router>({
			links: [
				httpBatchStreamLink({
					url,
					transformer: superjson,
					fetch: fetchWithReadTimeout,
				}),
			],
		});
		const started = Date.now();
		const order: string[] = [];
		const fast = client.fast.query().then((value) => {
			order.push(value);
			return Date.now() - started;
		});
		const slow = client.slow.query().then((value) => {
			order.push(value);
			return Date.now() - started;
		});
		const [fastMs, slowMs] = await Promise.all([fast, slow]);

		expect(order).toEqual(["fast", "slow"]);
		expect(fastMs).toBeLessThan(SLOW_MS / 2);
		expect(slowMs).toBeGreaterThanOrEqual(SLOW_MS - 50);
		// One batched request, whose headers went out before the slow query finished.
		expect(headersAfterMs).toHaveLength(1);
		expect(headersAfterMs[0]).toBeLessThan(SLOW_MS / 2);
	});
});
