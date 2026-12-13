import type { AddressInfo } from "node:net";
import { db } from "@dokploy/server/db";
import {
	type CandidateMembership,
	connectWithFailover,
	DEFAULT_CONNECT_TIMEOUT_MS,
	type DialOptions,
	dialSsh,
	FAILOVER_CONNECT_TIMEOUT_MS,
	HostKeyMismatchError,
	HostKeyNotPinnedError,
	isFailoverError,
	NoPathError,
	orderCandidates,
	type PathCandidate,
	PROBE_INTERVAL_MS,
	resetFailover,
} from "@dokploy/server/services/abhash/ssh/paths";
import {
	fingerprint,
	hostKeyVerdict,
} from "@dokploy/server/services/abhash/ssh/pool";
import { type Client, Server, utils } from "ssh2";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

const netbird: CandidateMembership = {
	providerId: "nb",
	name: "NetBird",
	kind: "netbird",
	meshIp: "10.88.0.5",
	preferred: true,
	active: true,
	range: "10.88.0.0/16",
};
const tailscale: CandidateMembership = {
	providerId: "ts",
	name: "Tailscale",
	kind: "tailscale",
	meshIp: "100.90.0.5",
	preferred: false,
	active: true,
	range: "100.64.0.0/10",
};
const addresses = (list: PathCandidate[]) => list.map((entry) => entry.address);

describe("candidate order with one network (unchanged)", () => {
	const single = { multiNetwork: false, publicFallback: false };

	it("public connect: just the registered address", () => {
		expect(
			orderCandidates({
				...single,
				ipAddress: "203.0.113.5",
				connectVia: "public",
				memberships: [{ ...tailscale, preferred: true }],
			}),
		).toEqual([
			{
				address: "203.0.113.5",
				network: null,
				providerId: null,
				kind: null,
			},
		]);
	});

	it("mesh connect: just the mesh address", () => {
		expect(
			addresses(
				orderCandidates({
					...single,
					ipAddress: "203.0.113.5",
					connectVia: "mesh",
					memberships: [{ ...tailscale, preferred: true }],
				}),
			),
		).toEqual(["100.90.0.5"]);
	});

	it("mesh connect without a mesh address: the registered address", () => {
		expect(
			addresses(
				orderCandidates({
					...single,
					ipAddress: "203.0.113.5",
					connectVia: "mesh",
					memberships: [],
				}),
			),
		).toEqual(["203.0.113.5"]);
	});

	it("a server registered by its Tailscale address keeps using it", () => {
		const list = orderCandidates({
			...single,
			ipAddress: "100.90.0.5",
			connectVia: "public",
			memberships: [{ ...tailscale, preferred: true }],
		});
		expect(addresses(list)).toEqual(["100.90.0.5"]);
		expect(list[0]?.network).toBe("Tailscale");
	});

	it("ignores a stale membership of a network that was switched off", () => {
		expect(
			addresses(
				orderCandidates({
					...single,
					ipAddress: "203.0.113.5",
					connectVia: "mesh",
					memberships: [
						{ ...tailscale, active: false, preferred: false },
						{ ...netbird },
					],
				}),
			),
		).toEqual(["10.88.0.5"]);
	});

	it("never offers a second address, even with two rows", () => {
		expect(
			orderCandidates({
				...single,
				ipAddress: "203.0.113.5",
				connectVia: "mesh",
				memberships: [netbird, tailscale],
			}),
		).toHaveLength(1);
	});
});

describe("candidate order with several networks", () => {
	const multi = { multiNetwork: true, publicFallback: false };

	it("tries the preferred network, then the others, whatever the input order", () => {
		expect(
			addresses(
				orderCandidates({
					...multi,
					ipAddress: "203.0.113.5",
					connectVia: "mesh",
					memberships: [tailscale, netbird],
				}),
			),
		).toEqual(["10.88.0.5", "100.90.0.5"]);
	});

	it("does not fall back to a public address unless allowed", () => {
		const input = {
			...multi,
			ipAddress: "203.0.113.5",
			connectVia: "mesh" as const,
			memberships: [netbird, tailscale],
		};
		expect(addresses(orderCandidates(input))).not.toContain("203.0.113.5");
		expect(
			addresses(orderCandidates({ ...input, publicFallback: true })),
		).toEqual(["10.88.0.5", "100.90.0.5", "203.0.113.5"]);
	});

	it("connects nowhere once every network is off, unless public fallback is allowed", () => {
		const input = {
			...multi,
			ipAddress: "203.0.113.5",
			connectVia: "mesh" as const,
			memberships: [
				{ ...netbird, active: false },
				{ ...tailscale, active: false },
			],
		};
		expect(orderCandidates(input)).toEqual([]);
		expect(
			addresses(orderCandidates({ ...input, publicFallback: true })),
		).toEqual(["203.0.113.5"]);
	});

	it("refuses to connect when there is no path at all", async () => {
		await expect(
			connectWithFailover("s-none", [], async () => "client"),
		).rejects.toBeInstanceOf(NoPathError);
	});

	it("leaves inactive networks out", () => {
		expect(
			addresses(
				orderCandidates({
					...multi,
					ipAddress: "203.0.113.5",
					connectVia: "mesh",
					memberships: [netbird, { ...tailscale, active: false }],
				}),
			),
		).toEqual(["10.88.0.5"]);
	});

	it("keeps a registered Tailscale address as a secure fallback", () => {
		const list = orderCandidates({
			...multi,
			ipAddress: "100.90.0.5",
			connectVia: "mesh",
			memberships: [netbird, { ...tailscale, meshIp: null }],
		});
		expect(addresses(list)).toEqual(["10.88.0.5", "100.90.0.5"]);
		expect(list[1]?.network).toBe("Tailscale");
	});

	it("does not list the same address twice", () => {
		expect(
			addresses(
				orderCandidates({
					...multi,
					ipAddress: "100.90.0.5",
					connectVia: "mesh",
					memberships: [netbird, tailscale],
				}),
			),
		).toEqual(["10.88.0.5", "100.90.0.5"]);
	});

	it("public connect keeps the registered address first", () => {
		expect(
			addresses(
				orderCandidates({
					...multi,
					ipAddress: "203.0.113.5",
					connectVia: "public",
					memberships: [netbird, tailscale],
				}),
			)[0],
		).toBe("203.0.113.5");
	});
});

const withCode = (code: string) =>
	Object.assign(new Error(`connect ${code}`), { code });

describe("which errors fail over", () => {
	it("connection-level errors do", () => {
		for (const code of [
			"ECONNREFUSED",
			"EHOSTUNREACH",
			"ENETUNREACH",
			"ETIMEDOUT",
		]) {
			expect(isFailoverError(withCode(code)), code).toBe(true);
		}
		expect(
			isFailoverError(
				Object.assign(new Error("Timed out while waiting for handshake"), {
					level: "client-timeout",
				}),
			),
		).toBe(true);
	});

	it("host key, authentication and handshake errors never do", () => {
		for (const error of [
			new HostKeyMismatchError("s1"),
			new HostKeyNotPinnedError("s1"),
			Object.assign(new Error("All configured authentication methods failed"), {
				level: "client-authentication",
			}),
			Object.assign(new Error("Handshake failed: no matching cipher"), {
				level: "handshake",
			}),
			new Error("Host denied (verification failed)"),
			Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
			"nothing",
			null,
		]) {
			expect(isFailoverError(error), String(error)).toBe(false);
		}
	});
});

const nb: PathCandidate = {
	address: "10.88.0.5",
	network: "NetBird",
	providerId: "nb",
	kind: "netbird",
};
const ts: PathCandidate = {
	address: "100.90.0.5",
	network: "Tailscale",
	providerId: "ts",
	kind: "tailscale",
};
const pub: PathCandidate = {
	address: "203.0.113.5",
	network: null,
	providerId: null,
	kind: null,
};

describe("connecting with failover", () => {
	afterEach(() => resetFailover());

	it("one candidate: one plain attempt with the usual timeout", async () => {
		const dial = vi.fn(async () => "client");
		const onFailover = vi.fn();
		const result = await connectWithFailover("s1", [pub], dial, {
			onFailover,
		});
		expect(result.candidate).toBe(pub);
		expect(dial).toHaveBeenCalledTimes(1);
		expect(dial).toHaveBeenCalledWith(pub, {
			timeoutMs: DEFAULT_CONNECT_TIMEOUT_MS,
			mayPin: true,
		});
		expect(onFailover).not.toHaveBeenCalled();
	});

	it("one candidate: an unreachable server is an error, not a failover", async () => {
		const dial = vi.fn(async () => {
			throw withCode("ECONNREFUSED");
		});
		await expect(connectWithFailover("s1", [nb], dial)).rejects.toThrow(
			"ECONNREFUSED",
		);
		expect(dial).toHaveBeenCalledTimes(1);
	});

	it("moves on when the preferred path doesn't connect", async () => {
		const dial = vi.fn(
			async (candidate: PathCandidate, _options: DialOptions) => {
				if (candidate === nb) throw withCode("EHOSTUNREACH");
				return "client";
			},
		);
		const onFailover = vi.fn();
		const result = await connectWithFailover("s1", [nb, ts], dial, {
			onFailover,
		});
		expect(result.candidate).toBe(ts);
		expect(dial.mock.calls.map((call) => call[1])).toEqual([
			{ timeoutMs: FAILOVER_CONNECT_TIMEOUT_MS, mayPin: true },
			{ timeoutMs: DEFAULT_CONNECT_TIMEOUT_MS, mayPin: false },
		]);
		expect(onFailover).toHaveBeenCalledWith(
			expect.objectContaining({ from: nb, to: ts }),
		);
		expect(onFailover.mock.calls[0]?.[0].reason).toContain("EHOSTUNREACH");
	});

	it("stops at a host key mismatch on the preferred path", async () => {
		const dial = vi.fn(async () => {
			throw new HostKeyMismatchError("s1", nb.address);
		});
		await expect(connectWithFailover("s1", [nb, ts], dial)).rejects.toThrow(
			HostKeyMismatchError,
		);
		expect(dial).toHaveBeenCalledTimes(1);
	});

	it("stops at an authentication failure", async () => {
		const dial = vi.fn(async () => {
			throw Object.assign(new Error("auth failed"), {
				level: "client-authentication",
			});
		});
		await expect(connectWithFailover("s1", [nb, ts], dial)).rejects.toThrow(
			"auth failed",
		);
		expect(dial).toHaveBeenCalledTimes(1);
	});

	it("stops at a host key mismatch on a fallback path too", async () => {
		const dial = vi.fn(
			async (candidate: PathCandidate, _options: DialOptions) => {
				if (candidate === nb) throw withCode("ETIMEDOUT");
				if (candidate === ts) throw new HostKeyMismatchError("s1", ts.address);
				return "client";
			},
		);
		await expect(
			connectWithFailover("s1", [nb, ts, pub], dial),
		).rejects.toThrow(HostKeyMismatchError);
		expect(dial).toHaveBeenCalledTimes(2);
	});

	it("leaves a failed preferred path alone for a minute, then returns to it", async () => {
		let clock = 1_000_000;
		let nbDown = true;
		const dial = vi.fn(
			async (candidate: PathCandidate, _options: DialOptions) => {
				if (candidate === nb && nbDown) throw withCode("ECONNREFUSED");
				return candidate.address;
			},
		);
		const onFailover = vi.fn();
		const onRecover = vi.fn();
		const hooks = { onFailover, onRecover, now: () => clock };

		await connectWithFailover("s1", [nb, ts], dial, hooks);
		expect(dial).toHaveBeenCalledTimes(2);

		// Within the minute: straight to the working fallback, no new notice.
		clock += PROBE_INTERVAL_MS - 1_000;
		dial.mockClear();
		const again = await connectWithFailover("s1", [nb, ts], dial, hooks);
		expect(again.candidate).toBe(ts);
		expect(dial.mock.calls.map((call) => call[0])).toEqual([ts]);
		expect(onFailover).toHaveBeenCalledTimes(1);

		// After the minute the preferred path is tried again and wins.
		nbDown = false;
		clock += 2_000;
		dial.mockClear();
		const back = await connectWithFailover("s1", [nb, ts], dial, hooks);
		expect(back.candidate).toBe(nb);
		expect(onRecover).toHaveBeenCalledWith(
			expect.objectContaining({ from: ts, to: nb }),
		);
	});

	it("tries the working fallback before other ones", async () => {
		let clock = 0;
		const dial = vi.fn(
			async (candidate: PathCandidate, _options: DialOptions) => {
				if (candidate === nb || candidate === ts)
					throw withCode("ECONNREFUSED");
				return "ok";
			},
		);
		const hooks = { now: () => clock };
		await connectWithFailover("s1", [nb, ts, pub], dial, hooks);
		clock += 1_000;
		dial.mockClear();
		await connectWithFailover("s1", [nb, ts, pub], dial, hooks);
		expect(dial.mock.calls[0]?.[0]).toBe(pub);
	});

	it("throws the last error when nothing answers", async () => {
		const dial = vi.fn(
			async (candidate: PathCandidate, _options: DialOptions) => {
				throw withCode(candidate === nb ? "ECONNREFUSED" : "ENETUNREACH");
			},
		);
		await expect(connectWithFailover("s1", [nb, ts], dial)).rejects.toThrow(
			"ENETUNREACH",
		);
	});
});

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

const keyA = Buffer.from("host-key-a");
const keyB = Buffer.from("host-key-b");

describe("host key checks on every path", () => {
	beforeEach(() => {
		pins.hostKey = null;
		pins.mismatch = false;
		pins.inserts = 0;
		mockMetaTable();
	});

	it("pins on first use over the preferred path", async () => {
		expect(await hostKeyVerdict("s1", keyA, { mayPin: true })).toBe("ok");
		expect(pins.hostKey).toBe(fingerprint(keyA));
	});

	it("never pins over a failover path", async () => {
		expect(await hostKeyVerdict("s1", keyA, { mayPin: false })).toBe(
			"unpinned",
		);
		expect(pins.inserts).toBe(0);
		expect(pins.hostKey).toBeNull();
	});

	it("flags a different key on any path", async () => {
		pins.hostKey = fingerprint(keyA);
		expect(await hostKeyVerdict("s1", keyB, { mayPin: false })).toBe(
			"mismatch",
		);
		expect(pins.mismatch).toBe(true);
		expect(await hostKeyVerdict("s1", keyA, { mayPin: false })).toBe("ok");
	});
});

/**
 * Real SSH servers on loopback stand in for two networks. Each "network
 * address" maps to its own port, so the test runs the same on every OS.
 */
describe("failover against real SSH servers", () => {
	const hostKey = utils.generateKeyPairSync("ed25519").private;
	const otherKey = utils.generateKeyPairSync("ed25519").private;
	const clientKey = utils.generateKeyPairSync("ed25519").private;
	const servers = new Map<
		string,
		{ server: Server; port: number; clients: Set<{ end: () => void }> }
	>();
	const seen: string[] = [];
	const open: Client[] = [];

	const start = (name: string, key: string, port = 0) =>
		new Promise<number>((resolve) => {
			const clients = new Set<{ end: () => void }>();
			const server = new Server({ hostKeys: [key] }, (client) => {
				clients.add(client);
				client.on("close", () => clients.delete(client));
				client.on("error", () => {});
				client.on("authentication", (context) => context.accept());
				client.on("ready", () => seen.push(name));
			});
			server.on("error", () => {});
			server.listen(port, "127.0.0.1", () => {
				const bound = (server.address() as AddressInfo).port;
				servers.set(name, { server, port: bound, clients });
				resolve(bound);
			});
		});

	const stop = (name: string) =>
		new Promise<void>((resolve) => {
			const entry = servers.get(name);
			if (!entry) return resolve();
			servers.delete(name);
			entry.server.close(() => resolve());
			for (const client of entry.clients) client.end();
		});

	let ports: Record<string, number> = {};
	const dial = (
		candidate: PathCandidate,
		options: { timeoutMs: number; mayPin: boolean },
	) =>
		dialSsh(
			"s1",
			"127.0.0.1",
			{
				port: ports[candidate.address] as number,
				username: "root",
				privateKey: clientKey,
			},
			{
				timeoutMs: options.timeoutMs,
				verify: (key) => hostKeyVerdict("s1", key, { mayPin: options.mayPin }),
			},
		).then((client) => {
			open.push(client);
			return client;
		});

	const deadPort = async () => {
		const port = await start("probe", hostKey);
		await stop("probe");
		return port;
	};

	beforeEach(() => {
		pins.hostKey = null;
		pins.mismatch = false;
		pins.inserts = 0;
		seen.length = 0;
		mockMetaTable();
		resetFailover();
	});

	afterEach(async () => {
		for (const client of open.splice(0)) client.end();
		for (const name of [...servers.keys()]) await stop(name);
	});

	afterAll(() => resetFailover());

	it("uses the preferred path, fails over, refuses a different key, and recovers", async () => {
		ports = {
			[nb.address]: await start("netbird", hostKey),
			[ts.address]: await start("tailscale", hostKey),
		};
		let clock = 5_000_000;
		const events: string[] = [];
		const hooks = {
			now: () => clock,
			onFailover: () => {
				events.push("failover");
			},
			onRecover: () => {
				events.push("recover");
			},
		};

		// (a) The preferred path is used, and pins the key.
		const first = await connectWithFailover("s1", [nb, ts], dial, hooks);
		expect(first.candidate).toBe(nb);
		expect(seen).toEqual(["netbird"]);
		expect(pins.hostKey).not.toBeNull();

		// (b) The preferred server goes away: Dokploy moves to the other one.
		const netbirdPort = ports[nb.address] as number;
		await stop("netbird");
		const second = await connectWithFailover("s1", [nb, ts], dial, hooks);
		expect(second.candidate).toBe(ts);
		expect(seen).toEqual(["netbird", "tailscale"]);
		expect(events).toEqual(["failover"]);

		// (c) The fallback answers with a different host key: hard stop.
		await stop("tailscale");
		ports[ts.address] = await start("impostor", otherKey);
		resetFailover();
		await expect(
			connectWithFailover("s1", [nb, ts], dial, hooks),
		).rejects.toThrow(HostKeyMismatchError);
		expect(pins.mismatch).toBe(true);
		expect(seen).toEqual(["netbird", "tailscale"]);

		// (d) The preferred path comes back: Dokploy returns to it.
		await stop("impostor");
		pins.mismatch = false;
		ports[ts.address] = await start("tailscale", hostKey);
		await connectWithFailover("s1", [nb, ts], dial, hooks);
		ports[nb.address] = await start("netbird", hostKey, netbirdPort);
		clock += PROBE_INTERVAL_MS + 1_000;
		const back = await connectWithFailover("s1", [nb, ts], dial, hooks);
		expect(back.candidate).toBe(nb);
		expect(events.at(-1)).toBe("recover");
		expect(pins.mismatch).toBe(false);
	});

	it("does not pin a key over a failover path", async () => {
		ports = {
			[nb.address]: await deadPort(),
			[ts.address]: await start("tailscale", hostKey),
		};
		await expect(connectWithFailover("s1", [nb, ts], dial)).rejects.toThrow(
			HostKeyNotPinnedError,
		);
		expect(pins.inserts).toBe(0);
		expect(pins.hostKey).toBeNull();
	});

	it("does not fail over to a public address on a key mismatch", async () => {
		ports = {
			[nb.address]: await start("impostor", otherKey),
			[pub.address]: await start("public", hostKey),
		};
		pins.hostKey = "SHA256:pinned-earlier";
		await expect(connectWithFailover("s1", [nb, pub], dial)).rejects.toThrow(
			HostKeyMismatchError,
		);
		expect(seen).toEqual([]);
	});
});
