import net, { type AddressInfo } from "node:net";
import { dialSsh } from "@dokploy/server/services/abhash/ssh/paths";
import { afterEach, describe, expect, it } from "vitest";

// A server that is half dead: the TCP connection opens, SSH never answers,
// and the socket drops after the handshake timeout. ssh2 then reports two
// errors on the same client (the timeout, then "Connection lost before
// handshake"). With a one-shot error listener the second one has no
// listener and Node exits the process: Dokploy crash-looped on 2026-12-16
// while lastos-dev was down.
describe("dialSsh against a half-dead host", () => {
	const sockets: net.Socket[] = [];
	let server: net.Server | null = null;

	afterEach(async () => {
		for (const socket of sockets.splice(0)) socket.destroy();
		await new Promise<void>((resolve) =>
			server ? server.close(() => resolve()) : resolve(),
		);
		server = null;
	});

	const silentHost = (dropAfterMs: number) =>
		new Promise<number>((resolve) => {
			server = net.createServer((socket) => {
				sockets.push(socket);
				socket.on("error", () => {});
				setTimeout(() => socket.destroy(), dropAfterMs);
			});
			server.listen(0, "127.0.0.1", () =>
				resolve((server?.address() as AddressInfo).port),
			);
		});

	it("rejects once and survives the second error", async () => {
		const port = await silentHost(400);
		const uncaught: unknown[] = [];
		const onUncaught = (error: unknown) => uncaught.push(error);
		process.on("uncaughtException", onUncaught);
		try {
			await expect(
				dialSsh(
					"dead",
					"127.0.0.1",
					{ port, username: "root", privateKey: undefined },
					{ timeoutMs: 200, verify: async () => "ok" },
				),
			).rejects.toThrow();
			// Let the dropped socket deliver its late error.
			await new Promise((resolve) => setTimeout(resolve, 600));
			expect(uncaught).toEqual([]);
		} finally {
			process.off("uncaughtException", onUncaught);
		}
	});
});
