import type { AddressInfo } from "node:net";
import { db } from "@dokploy/server/db";
import {
	connectWithFailover,
	type PathCandidate,
	resetFailover,
} from "@dokploy/server/services/abhash/ssh/paths";
import {
	fingerprint,
	keyCheckedTarget,
} from "@dokploy/server/services/abhash/ssh/pool";
import { retireSshConnections } from "@dokploy/server/utils/process/sshPool";
import { getRemoteDocker } from "@dokploy/server/utils/servers/remote-docker";
import { type Connection, Server, utils } from "ssh2";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

const paths = vi.hoisted(() => ({ candidates: [] as unknown[] }));

vi.mock("@dokploy/server/services/abhash/ssh/address", () => ({
	connectCandidates: vi.fn(async () => paths.candidates),
}));

vi.mock("@dokploy/server/services/server", () => ({
	findServerById: vi.fn(async () => ({ ...server(), sshKeyId: "key" })),
}));

/** The pinned key as the database would hold it, behind the mocked db. */
const pins = { hostKey: null as string | null, mismatch: false, inserts: 0 };

const mockMetaTable = () => {
	vi.mocked(db.query.abhashServerMeta.findFirst).mockImplementation(
		(async () => ({
			serverId: "s1",
			organizationId: "o1",
			hostKey: pins.hostKey,
		})) as never,
	);
	vi.mocked(db.insert).mockImplementation((() => ({
		values: (values: { hostKey: string }) => ({
			onConflictDoUpdate: async () => {
				pins.inserts++;
				pins.hostKey ??= values.hostKey;
			},
		}),
	})) as never);
	vi.mocked(db.update).mockImplementation((() => ({
		set: (values: { hostKeyMismatch?: boolean }) => ({
			where: async () => {
				if (values.hostKeyMismatch) pins.mismatch = true;
			},
		}),
	})) as never);
};

/**
 * An SSH server that stands in for a Docker host: docker-modem runs
 * `docker system dial-stdio` and speaks HTTP over the channel, so this
 * answers the ping that Dockerode sends.
 */
const hostKey = utils.generateKeyPairSync("ed25519").private;
const otherKey = utils.generateKeyPairSync("ed25519").private;
const clientKey = utils.generateKeyPairSync("ed25519").private;
const logins: string[] = [];
const running: { server: Server; clients: Set<Connection> }[] = [];

const start = (name: string, key: string) =>
	new Promise<number>((resolve) => {
		const clients = new Set<Connection>();
		const server = new Server({ hostKeys: [key] }, (client) => {
			clients.add(client);
			client.on("close", () => clients.delete(client));
			client.on("error", () => {});
			client.on("authentication", (context) => context.accept());
			client.on("ready", () => {
				logins.push(name);
				client.on("session", (accept) => {
					accept().on("exec", (acceptExec, _reject, info) => {
						const stream = acceptExec();
						// With several paths Dokploy first asks the server for a sign of life.
						if (info.command === "true") {
							stream.exit(0);
							stream.end();
							return;
						}
						if (info.command !== "docker system dial-stdio") {
							stream.exit(127);
							stream.end();
							return;
						}
						stream.once("data", () => {
							stream.write(
								"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK",
							);
							stream.exit(0);
							stream.end();
						});
					});
				});
			});
		});
		server.listen(0, "127.0.0.1", () => {
			running.push({ server, clients });
			resolve((server.address() as AddressInfo).port);
		});
	});

const stopAll = async () => {
	for (const entry of running.splice(0)) {
		for (const client of entry.clients) client.end();
		await new Promise<void>((resolve) => entry.server.close(() => resolve()));
	}
};

const preferred: PathCandidate = {
	address: "127.0.0.1",
	network: "NetBird",
	providerId: "nb",
	kind: "netbird",
};

let port = 0;
const server = () => ({
	serverId: "s1",
	ipAddress: "203.0.113.5",
	organizationId: "o1",
	port,
	username: "root",
	sshKey: { privateKey: clientKey },
});
// The real client Dokploy uses: Dockerode over docker-modem over ssh2.
// Connections are shared, so each ping starts from none to log in again.
const ping = async () => {
	retireSshConnections("s1");
	return (await getRemoteDocker("s1")).ping();
};

describe("Docker over SSH checks the pinned host key", () => {
	beforeAll(() => mockMetaTable());
	beforeEach(() => {
		pins.hostKey = null;
		pins.mismatch = false;
		pins.inserts = 0;
		logins.length = 0;
		paths.candidates = [preferred];
		mockMetaTable();
		resetFailover();
	});
	afterEach(stopAll);
	afterAll(() => resetFailover());

	it("connects when the key matches, and pins it over the preferred path", async () => {
		port = await start("docker", hostKey);
		expect(String(await ping())).toBe("OK");
		expect(pins.hostKey).toMatch(/^SHA256:/);
		const pinned = pins.hostKey;
		expect(String(await ping())).toBe("OK");
		expect(pins.hostKey).toBe(pinned);
		expect(pins.mismatch).toBe(false);
	});

	it("refuses a different key and flags it, before logging in", async () => {
		port = await start("impostor", otherKey);
		pins.hostKey = fingerprint(Buffer.from("the real host key"));
		await expect(ping()).rejects.toThrow(/verification failed/i);
		expect(pins.mismatch).toBe(true);
		expect(logins).toEqual([]);
	});

	it("never pins a key over a failover path", async () => {
		port = await start("docker", hostKey);
		const fallback: PathCandidate = {
			...preferred,
			providerId: "ts",
			network: "Tailscale",
		};
		// The preferred path is down, so Dokploy works over the fallback.
		const down: PathCandidate = { ...preferred, address: "127.0.0.9" };
		paths.candidates = [down, fallback];
		await connectWithFailover("s1", [down, fallback], async (candidate) => {
			if (candidate === down) {
				throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
			}
			return true;
		});
		await expect(ping()).rejects.toThrow(/hasn't seen this server's/i);
		expect(pins.inserts).toBe(0);
		expect(pins.hostKey).toBeNull();
		expect(logins).toEqual([]);

		// With the key pinned earlier over the preferred path, it works.
		pins.hostKey = (await keyOf(port)) as string;
		expect(String(await ping())).toBe("OK");
	});
});

/** Logs in with plain ssh2 the way the log and terminal streams do. */
const login = async (address: string) => {
	const { Client } = await import("ssh2");
	const target = await keyCheckedTarget(server(), address);
	return new Promise<void>((resolve, reject) => {
		const client = new Client();
		client
			.on("ready", () => {
				client.end();
				resolve();
			})
			.on("error", reject)
			.connect({
				...target,
				host: "127.0.0.1",
				port,
				username: "root",
				privateKey: clientKey,
			});
	});
};

describe("log and terminal streams keep their address and check the key", () => {
	beforeEach(() => {
		pins.hostKey = null;
		pins.mismatch = false;
		pins.inserts = 0;
		logins.length = 0;
		paths.candidates = [preferred];
		mockMetaTable();
	});
	afterEach(stopAll);

	it("keeps the address it is given", async () => {
		const target = await keyCheckedTarget(server(), "203.0.113.5");
		expect(target.host).toBe("203.0.113.5");
		expect(typeof target.hostVerifier).toBe("function");
	});

	it("pins the key over the preferred path and connects again with it", async () => {
		port = await start("stream", hostKey);
		await login("127.0.0.1");
		expect(pins.hostKey).toMatch(/^SHA256:/);
		await login("127.0.0.1");
		expect(logins).toEqual(["stream", "stream"]);
		expect(pins.mismatch).toBe(false);
	});

	it("refuses a different key and flags it, before logging in", async () => {
		port = await start("impostor", otherKey);
		pins.hostKey = fingerprint(Buffer.from("the real host key"));
		await expect(login("203.0.113.5")).rejects.toThrow(/verification failed/i);
		expect(pins.mismatch).toBe(true);
		expect(logins).toEqual([]);
	});

	it("connects as before on another address with nothing pinned, and pins nothing", async () => {
		port = await start("stream", hostKey);
		await login("203.0.113.5");
		expect(logins).toEqual(["stream"]);
		expect(pins.inserts).toBe(0);
		expect(pins.hostKey).toBeNull();
	});
});

/** The fingerprint of the key a server presents, read with ssh2 itself. */
const keyOf = async (at: number) => {
	const { Client } = await import("ssh2");
	return new Promise<string>((resolve, reject) => {
		const client = new Client();
		client
			.on("error", () => {})
			.connect({
				host: "127.0.0.1",
				port: at,
				username: "root",
				privateKey: clientKey,
				hostVerifier: (key: Buffer) => {
					resolve(fingerprint(key));
					client.end();
					return false;
				},
			});
		setTimeout(() => reject(new Error("no key")), 5_000).unref();
	});
};
