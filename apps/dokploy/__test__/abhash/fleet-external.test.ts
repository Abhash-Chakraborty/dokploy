import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import { probeExternal } from "@dokploy/server/services/fleet";
import { describe, expect, it } from "vitest";

const base = {
	serverId: "web-space",
	name: "web space",
	ipAddress: "127.0.0.1",
	serverType: "deploy" as const,
};

describe("probeExternal", () => {
	it("follows whether the port accepts connections", async () => {
		const listener = createServer((socket) => socket.end());
		await new Promise<void>((resolve) =>
			listener.listen(0, "127.0.0.1", resolve),
		);
		const { port } = listener.address() as AddressInfo;

		const up = await probeExternal(base, port, 2_000);
		expect(up).toMatchObject({ external: true, reachable: true });
		expect(up.dockerVersion).toBeUndefined();

		await new Promise((resolve) => listener.close(resolve));
		const down = await probeExternal(base, port, 2_000);
		expect(down).toMatchObject({ external: true, reachable: false });
		expect(down.error).toBeTruthy();
	});
});
