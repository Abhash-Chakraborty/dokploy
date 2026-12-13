import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { db } from "@dokploy/server/db";
import {
	abhashMeshOrg,
	abhashMeshProvider,
	abhashServerMesh,
	abhashServerMeta,
	auditLog,
	organization,
	server,
	sshKeys,
	user,
} from "@dokploy/server/db/schema";
import { contextFor } from "@dokploy/server/services/abhash/firewall/apply";
import { checkLeave } from "@dokploy/server/services/abhash/mesh/membership";
import {
	setActiveProvider,
	setPreferredProvider,
	setProviderActive,
} from "@dokploy/server/services/abhash/mesh/service";
import { connectCandidates } from "@dokploy/server/services/abhash/ssh/address";
import {
	failoverState,
	resetFailover,
} from "@dokploy/server/services/abhash/ssh/paths";
import {
	closeAllConnections,
	closeConnection,
	directSshTarget,
	execPooled,
	HostKeyMismatchError,
} from "@dokploy/server/services/abhash/ssh/pool";
import { getRemoteDocker } from "@dokploy/server/utils/servers/remote-docker";
import { and, eq, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { Client, Server, utils } from "ssh2";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const suffix = nanoid(8).toLowerCase();
const organizationId = `multinet-${suffix}`;
const ownerId = `${organizationId}-owner`;

const migration = readFileSync(
	path.resolve(__dirname, "../../drizzle/0256_abhash_multi_network.sql"),
	"utf8",
)
	.split("--> statement-breakpoint")
	.map((statement) => statement.trim())
	.filter(Boolean);

beforeAll(async () => {
	await db.insert(user).values({
		id: ownerId,
		email: `${ownerId}@sandbox.test`,
		emailVerified: true,
		expirationDate: new Date().toISOString(),
		createdAt2: new Date().toISOString(),
		updatedAt: new Date(),
	} as never);
	await db.insert(organization).values({
		id: organizationId,
		name: `Multinet ${suffix}`,
		ownerId,
		createdAt: new Date(),
	});
});

afterAll(async () => {
	closeAllConnections();
	resetFailover();
	await db.delete(organization).where(eq(organization.id, organizationId));
	await db.delete(user).where(eq(user.id, ownerId));
});

/**
 * Runs the migration against tables in the shape v0.52 left them, in a
 * schema of their own, and rolls everything back at the end.
 */
describe("the multi-network migration", () => {
	it("keeps one-network data as it was and is safe to run twice", async () => {
		const schema = `mig_${suffix}`;
		const rollback = new Error("rollback");
		await db
			.transaction(async (tx) => {
				await tx.execute(sql.raw(`CREATE SCHEMA "${schema}"`));
				await tx.execute(
					sql.raw(`SET LOCAL search_path TO "${schema}", public`),
				);
				await tx.execute(
					sql.raw(`CREATE TABLE abhash_mesh_provider (
						id text PRIMARY KEY, organization_id text NOT NULL, name text NOT NULL,
						kind text NOT NULL, active boolean NOT NULL DEFAULT false,
						created_at timestamp NOT NULL DEFAULT now())`),
				);
				await tx.execute(
					sql.raw(
						"CREATE UNIQUE INDEX abhash_mesh_provider_active_idx ON abhash_mesh_provider (organization_id) WHERE active",
					),
				);
				await tx.execute(
					sql.raw(`CREATE TABLE abhash_server_mesh (
						server_id text PRIMARY KEY, provider_id text NOT NULL, mesh_ip text)`),
				);
				await tx.execute(
					sql.raw(
						`CREATE TABLE abhash_server_meta (server_id text PRIMARY KEY, connect_via text NOT NULL DEFAULT 'public')`,
					),
				);
				await tx.execute(
					sql.raw(`INSERT INTO abhash_mesh_provider (id, organization_id, name, kind, active) VALUES
						('p1', 'org-a', 'Tailscale', 'tailscale', true),
						('p2', 'org-a', 'NetBird', 'netbird', false),
						('p3', 'org-b', 'Headscale', 'headscale', false)`),
				);
				await tx.execute(
					sql.raw(`INSERT INTO abhash_server_mesh VALUES
						('s1', 'p1', '100.90.0.1'), ('s2', 'p1', '100.90.0.2')`),
				);

				for (let run = 0; run < 2; run++) {
					for (const statement of migration) {
						await tx.execute(sql.raw(statement));
					}
				}

				const providers = (await tx.execute(
					sql.raw(
						"SELECT id, active, preferred FROM abhash_mesh_provider ORDER BY id",
					),
				)) as unknown as { id: string; active: boolean; preferred: boolean }[];
				expect([...providers]).toEqual([
					{ id: "p1", active: true, preferred: true },
					{ id: "p2", active: false, preferred: false },
					{ id: "p3", active: false, preferred: false },
				]);

				const rows = (await tx.execute(
					sql.raw(
						"SELECT server_id, provider_id, mesh_ip FROM abhash_server_mesh ORDER BY server_id",
					),
				)) as unknown as Record<string, string>[];
				expect([...rows]).toEqual([
					{ server_id: "s1", provider_id: "p1", mesh_ip: "100.90.0.1" },
					{ server_id: "s2", provider_id: "p1", mesh_ip: "100.90.0.2" },
				]);

				const primary = (await tx.execute(
					sql.raw(`SELECT string_agg(a.attname, ',' ORDER BY a.attname) AS columns
						FROM pg_index i
						JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
						WHERE i.indrelid = '"${schema}".abhash_server_mesh'::regclass AND i.indisprimary`),
				)) as unknown as { columns: string }[];
				expect(primary[0]?.columns).toBe("provider_id,server_id");

				// A server can now be in a second network, and an organization
				// can have two active networks, but only one preferred.
				await tx.execute(
					sql.raw(
						`INSERT INTO abhash_server_mesh (server_id, provider_id, mesh_ip) VALUES ('s1', 'p2', '10.88.0.1')`,
					),
				);
				await tx.execute(
					sql.raw(
						`UPDATE abhash_mesh_provider SET active = true WHERE id = 'p2'`,
					),
				);
				await expect(
					tx.transaction(async (inner) => {
						await inner.execute(
							sql.raw(
								`UPDATE abhash_mesh_provider SET preferred = true WHERE id = 'p2'`,
							),
						);
					}),
				).rejects.toThrow();
				await expect(
					tx.transaction(async (inner) => {
						await inner.execute(
							sql.raw(
								`INSERT INTO abhash_server_mesh (server_id, provider_id) VALUES ('s1', 'p1')`,
							),
						);
					}),
				).rejects.toThrow();

				// Two active and none preferred: a re-run promotes exactly one.
				await tx.execute(
					sql.raw("UPDATE abhash_mesh_provider SET preferred = false"),
				);
				for (const statement of migration) {
					await tx.execute(sql.raw(statement));
				}
				const promoted = (await tx.execute(
					sql.raw(
						"SELECT id FROM abhash_mesh_provider WHERE preferred ORDER BY id",
					),
				)) as unknown as { id: string }[];
				expect(promoted.map((row) => row.id)).toEqual(["p1"]);

				const columns = (await tx.execute(
					sql.raw(`SELECT column_name FROM information_schema.columns
						WHERE table_schema = '${schema}' AND table_name = 'abhash_server_meta'`),
				)) as unknown as { column_name: string }[];
				expect(columns.map((row) => row.column_name)).toContain("connect_path");
				throw rollback;
			})
			.catch((error) => {
				if (error !== rollback) throw error;
			});
	});
});

describe("switching networks only changes flags", () => {
	it("keeps one active network unless the organization allows more", async () => {
		const [a, b] = await db
			.insert(abhashMeshProvider)
			.values([
				{
					organizationId,
					kind: "netbird",
					name: `NetBird ${suffix}`,
					baseUrl: "https://netbird.example.com",
					tokenRef: "${{secret.NETBIRD_TOKEN}}",
				},
				{
					organizationId,
					kind: "tailscale",
					name: `Tailscale ${suffix}`,
					baseUrl: "https://api.tailscale.com",
					tokenRef: "${{secret.TAILSCALE_API_KEY}}",
				},
			])
			.returning();
		if (!a || !b) throw new Error("providers not created");
		await setActiveProvider(organizationId, a.id);
		await expect(setProviderActive(organizationId, b.id, true)).rejects.toThrow(
			/more than one secure network/,
		);
		await db
			.insert(abhashMeshOrg)
			.values({ organizationId, multiNetwork: true });
		const both = await setProviderActive(organizationId, b.id, true);
		expect(both.map((row) => [row.id, row.preferred])).toEqual([
			[a.id, true],
			[b.id, false],
		]);
		const swapped = await setPreferredProvider(organizationId, b.id);
		expect(swapped[0]?.id).toBe(b.id);
		// Turning the preferred one off hands "preferred" to the other.
		const left = await setProviderActive(organizationId, b.id, false);
		expect(left.map((row) => [row.id, row.preferred])).toEqual([[a.id, true]]);
		await db
			.delete(abhashMeshProvider)
			.where(eq(abhashMeshProvider.organizationId, organizationId));
		await db
			.delete(abhashMeshOrg)
			.where(eq(abhashMeshOrg.organizationId, organizationId));
	});
});

/**
 * Real SSH servers on loopback addresses stand in for two networks and a
 * public address, all on one port the way a real server would be.
 */
// 127.0.0.2 and up answer on Linux; elsewhere set LOOPBACK_ALIASES=1 if they do.
const loopbackAliases =
	process.platform === "linux" || process.env.LOOPBACK_ALIASES === "1";
const live = loopbackAliases ? describe : describe.skip;

live("failover against real SSH servers", () => {
	const hostKey = utils.generateKeyPairSync("ed25519");
	const otherKey = utils.generateKeyPairSync("ed25519").private;
	const clientKey = utils.generateKeyPairSync("ed25519");
	const NETBIRD = "127.0.0.2";
	const TAILSCALE = "127.0.0.3";
	const PUBLIC = "127.0.0.4";
	const running = new Map<
		string,
		{ server: Server; clients: Set<{ end: () => void }> }
	>();
	const seen: string[] = [];
	let port = 0;
	let serverId = "";
	let netbirdId = "";

	const start = (name: string, address: string, key: string) =>
		new Promise<void>((resolve, reject) => {
			const clients = new Set<{ end: () => void }>();
			const ssh = new Server({ hostKeys: [key] }, (client) => {
				clients.add(client);
				client.on("close", () => clients.delete(client));
				client.on("error", () => {});
				client.on("authentication", (context) => context.accept());
				client.on("ready", () => {
					seen.push(name);
					client.on("session", (accept) => {
						accept().once("exec", (acceptExec, _reject, info) => {
							const stream = acceptExec();
							if (info.command === "docker system dial-stdio") {
								// Docker over SSH: answer the ping with this server's name.
								stream.once("data", () => {
									stream.write(
										`HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: ${name.length}\r\nConnection: close\r\n\r\n${name}`,
									);
									stream.exit(0);
									stream.end();
								});
								return;
							}
							stream.write(name);
							stream.exit(0);
							stream.end();
						});
					});
				});
			});
			ssh.once("error", reject);
			ssh.listen(port, address, () => {
				port = (ssh.address() as AddressInfo).port;
				running.set(name, { server: ssh, clients });
				resolve();
			});
		});

	const stop = (name: string) =>
		new Promise<void>((resolve) => {
			const entry = running.get(name);
			if (!entry) return resolve();
			running.delete(name);
			entry.server.close(() => resolve());
			for (const client of entry.clients) client.end();
		});

	const meta = () =>
		db.query.abhashServerMeta.findFirst({
			where: eq(abhashServerMeta.serverId, serverId),
		});

	beforeAll(async () => {
		await start("netbird", NETBIRD, hostKey.private);
		await start("tailscale", TAILSCALE, hostKey.private);
		await start("public", PUBLIC, hostKey.private);
		const [key] = await db
			.insert(sshKeys)
			.values({
				name: `multinet-${suffix}`,
				privateKey: clientKey.private,
				publicKey: clientKey.public,
				organizationId,
			})
			.returning();
		const [row] = await db
			.insert(server)
			.values({
				name: `multinet-${suffix}`,
				ipAddress: PUBLIC,
				port,
				username: "root",
				appName: `multinet-${suffix}`,
				sshKeyId: key?.sshKeyId,
				organizationId,
				serverStatus: "active",
				createdAt: new Date().toISOString(),
			} as never)
			.returning();
		serverId = row?.serverId as string;
		const [nb, ts] = await db
			.insert(abhashMeshProvider)
			.values([
				{
					organizationId,
					kind: "netbird",
					name: "NetBird",
					baseUrl: "https://netbird.example.com",
					tokenRef: "${{secret.NETBIRD_TOKEN}}",
					active: true,
					preferred: true,
				},
				{
					organizationId,
					kind: "tailscale",
					name: "Tailscale",
					baseUrl: "https://api.tailscale.com",
					tokenRef: "${{secret.TAILSCALE_API_KEY}}",
					active: true,
				},
			])
			.returning();
		netbirdId = nb?.id as string;
		await db.insert(abhashServerMesh).values([
			{ serverId, providerId: nb?.id as string, meshIp: NETBIRD },
			{ serverId, providerId: ts?.id as string, meshIp: TAILSCALE },
		]);
		await db
			.insert(abhashMeshOrg)
			.values({ organizationId, multiNetwork: true, publicFallback: false });
		await db
			.insert(abhashServerMeta)
			.values({ serverId, organizationId, connectVia: "mesh" });
	});

	afterAll(async () => {
		closeAllConnections();
		for (const name of [...running.keys()]) await stop(name);
	});

	const run = async () => (await execPooled(serverId, "whoami")).stdout;
	const reconnect = () => closeConnection(serverId);
	const audits = async (event: string) =>
		(
			await db.query.auditLog.findMany({
				where: and(
					eq(auditLog.organizationId, organizationId),
					eq(auditLog.resourceId, serverId),
				),
			})
		).filter((row) => row.metadata?.includes(event));

	it("orders the paths: preferred network, other network, no public", async () => {
		const candidates = await connectCandidates({
			serverId,
			ipAddress: PUBLIC,
			organizationId,
		});
		expect(candidates.map((entry) => entry.address)).toEqual([
			NETBIRD,
			TAILSCALE,
		]);
	});

	it("(a) uses the preferred network and pins the key there", async () => {
		expect(await run()).toBe("netbird");
		expect((await meta())?.hostKey).toMatch(/^SHA256:/);
		expect((await meta())?.connectPath).toBeNull();
	});

	it("(b) fails over to the other network when the preferred one is down", async () => {
		await stop("netbird");
		reconnect();
		expect(await run()).toBe("tailscale");
		const row = await meta();
		expect(row?.connectPath).toMatchObject({
			network: "Tailscale",
			preferredNetwork: "NetBird",
		});
		expect(await audits("ssh.failover")).toHaveLength(1);
	});

	it("never falls back to the public address unless allowed", async () => {
		await stop("tailscale");
		reconnect();
		resetFailover(serverId);
		await expect(run()).rejects.toThrow();
		expect(seen).not.toContain("public");

		await db
			.update(abhashMeshOrg)
			.set({ publicFallback: true })
			.where(eq(abhashMeshOrg.organizationId, organizationId));
		reconnect();
		resetFailover(serverId);
		expect(await run()).toBe("public");
		await db
			.update(abhashMeshOrg)
			.set({ publicFallback: false })
			.where(eq(abhashMeshOrg.organizationId, organizationId));
	});

	it("(c) refuses a different host key on the fallback instead of failing over", async () => {
		await start("impostor", TAILSCALE, otherKey);
		reconnect();
		resetFailover(serverId);
		await expect(run()).rejects.toThrow(HostKeyMismatchError);
		expect((await meta())?.hostKeyMismatch).toBe(true);
		expect(seen).not.toContain("impostor");
		await stop("impostor");
		await db
			.update(abhashServerMeta)
			.set({ hostKeyMismatch: false })
			.where(eq(abhashServerMeta.serverId, serverId));
	});

	it("(d) returns to the preferred network once it answers again", async () => {
		await start("tailscale", TAILSCALE, hostKey.private);
		reconnect();
		resetFailover(serverId);
		expect(await run()).toBe("tailscale");
		await start("netbird", NETBIRD, hostKey.private);
		// Skip the one-minute wait before the preferred path is tried again.
		const state = failoverState(serverId);
		if (state) state.preferredFailedAt = 0;
		reconnect();
		expect(await run()).toBe("netbird");
		expect((await meta())?.connectPath).toBeNull();
		expect(await audits("ssh.recovered")).not.toHaveLength(0);
	});

	it("clears a failover notice left over from before a restart", async () => {
		await db
			.update(abhashServerMeta)
			.set({
				connectPath: {
					address: TAILSCALE,
					network: "Tailscale",
					providerId: null,
					preferredAddress: NETBIRD,
					preferredNetwork: "NetBird",
					reason: "test",
					since: new Date().toISOString(),
				},
			})
			.where(eq(abhashServerMeta.serverId, serverId));
		resetFailover(serverId);
		reconnect();
		expect(await run()).toBe("netbird");
		expect((await meta())?.connectPath).toBeNull();
	});

	it("one-off clients use the working path and check the key there", async () => {
		const row = { serverId, ipAddress: PUBLIC, organizationId };
		const exec = async (target: Awaited<ReturnType<typeof directSshTarget>>) =>
			new Promise<string>((resolve, reject) => {
				const client = new Client();
				client
					.once("ready", () => {
						client.exec("whoami", (error, stream) => {
							if (error) return reject(error);
							let out = "";
							stream.on("data", (chunk: Buffer) => {
								out += chunk.toString();
							});
							stream.on("close", () => {
								client.end();
								resolve(out);
							});
						});
					})
					.once("error", reject)
					.connect({
						...target,
						port,
						username: "root",
						privateKey: clientKey.private,
						readyTimeout: 5_000,
					});
			});

		const preferred = await directSshTarget(row);
		expect(preferred.host).toBe(NETBIRD);
		expect(preferred.hostVerifier).toBeDefined();
		expect(await exec(preferred)).toBe("netbird");

		await stop("netbird");
		reconnect();
		const fallback = await directSshTarget(row);
		expect(fallback.host).toBe(TAILSCALE);
		expect(await exec(fallback)).toBe("tailscale");

		// A different key on that path is refused here too.
		await stop("tailscale");
		await start("impostor", TAILSCALE, otherKey);
		await expect(exec(fallback)).rejects.toThrow();
		expect(seen).not.toContain("impostor");
		await stop("impostor");
		await db
			.update(abhashServerMeta)
			.set({ hostKeyMismatch: false })
			.where(eq(abhashServerMeta.serverId, serverId));
		await start("tailscale", TAILSCALE, hostKey.private);
		await start("netbird", NETBIRD, hostKey.private);
		const state = failoverState(serverId);
		if (state) state.preferredFailedAt = 0;
		reconnect();
	});

	it("Docker over SSH uses the working path and refuses a different key", async () => {
		reconnect();
		resetFailover(serverId);
		expect(String(await (await getRemoteDocker(serverId)).ping())).toBe(
			"netbird",
		);

		// Someone answers on the preferred network with another key.
		await stop("netbird");
		await start("impostor", NETBIRD, otherKey);
		await expect((await getRemoteDocker(serverId)).ping()).rejects.toThrow();
		expect((await meta())?.hostKeyMismatch).toBe(true);
		expect(seen).not.toContain("impostor");
		await stop("impostor");
		await db
			.update(abhashServerMeta)
			.set({ hostKeyMismatch: false })
			.where(eq(abhashServerMeta.serverId, serverId));
		await start("netbird", NETBIRD, hostKey.private);
	});

	it("leaving the network Dokploy uses needs another path that really answers", async () => {
		reconnect();
		resetFailover(serverId);
		const input = { organizationId, serverId, providerId: netbirdId };
		expect(await checkLeave(input)).toMatchObject({
			allowed: true,
			needsConfirm: true,
		});
		await stop("tailscale");
		const refused = await checkLeave(input);
		expect(refused.allowed).toBe(false);
		expect(refused.reason).toMatch(/Tailscale/);
		await start("tailscale", TAILSCALE, hostKey.private);
	});

	it("protects every path in the firewall's lock-out guard", async () => {
		const context = await contextFor(serverId, organizationId);
		expect(context.origins?.map((origin) => origin.label)).toEqual([
			"NetBird",
			"Tailscale",
		]);
		// With several networks each path and rule carries its interface.
		expect(context.multiNetwork).toBe(true);
		expect(context.origins?.map((origin) => origin.interface)).toEqual([
			"wt0",
			"tailscale0",
		]);
		expect(context.meshNetworks?.map((entry) => entry.interface)).toEqual([
			"wt0",
			"tailscale0",
		]);
		// Loopback is no mesh range, so both fall back to the default range.
		expect(context.meshSubnets).toEqual(["100.64.0.0/10"]);
	});

	it("a preferred network change is flags only", async () => {
		await setPreferredProvider(
			organizationId,
			(
				await db.query.abhashMeshProvider.findFirst({
					where: and(
						eq(abhashMeshProvider.organizationId, organizationId),
						eq(abhashMeshProvider.kind, "tailscale"),
					),
				})
			)?.id as string,
		);
		reconnect();
		expect(await run()).toBe("tailscale");
		await setPreferredProvider(organizationId, netbirdId);
	});
});
