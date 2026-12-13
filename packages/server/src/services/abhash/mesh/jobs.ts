import { and, eq } from "drizzle-orm";
import { quote } from "shell-quote";
import { z } from "zod";
import { db } from "../../../db";
import {
	abhashServerMesh,
	abhashServerMeta,
	type MeshKind,
	server,
} from "../../../db/schema";
import { defineJob } from "../jobs/registry";
import { closeConnection, execPooled } from "../ssh/pool";
import { checkLeave } from "./membership";
import {
	activeProvider,
	activeProviders,
	clientFor,
	meshName,
	serverMemberships,
	serverMesh,
	syncOneNetwork,
	syncPeers,
} from "./service";

const statusScript: Record<MeshKind, string> = {
	netbird: "netbird status --json 2>/dev/null || netbird status 2>/dev/null",
	headscale: "tailscale status --json 2>/dev/null",
	tailscale: "tailscale status --json 2>/dev/null",
};

/**
 * Runs a client command as root. Installing the client and talking to its
 * daemon need root, and Dokploy often logs in as a sudo user instead.
 * `sudo -n` fails at once rather than waiting for a password prompt.
 */
export const asRoot = (command: string, username?: string | null) =>
	!username || username === "root"
		? command
		: `sudo -n sh -c ${quote([command])}`;

/** Reads the mesh address the client actually got, from the server itself. */
export const readMeshIp = (kind: MeshKind, output: string) => {
	try {
		const parsed = JSON.parse(output) as Record<string, unknown>;
		if (kind === "netbird") {
			const ip = (parsed.netbirdIp ?? parsed.netbird_ip) as string | undefined;
			return ip ? ip.split("/")[0] : null;
		}
		const ips = (parsed.Self as { TailscaleIPs?: string[] } | undefined)
			?.TailscaleIPs;
		return ips?.[0] ?? null;
	} catch {
		const match = output.match(/(\d+\.\d+\.\d+\.\d+)/);
		return match?.[1] ?? null;
	}
};

/**
 * The network a join or leave is for: the one asked for, which has to be
 * active, or the preferred one.
 */
const requireProvider = async (organizationId: string, providerId?: string) => {
	if (providerId) {
		const provider = (await activeProviders(organizationId)).find(
			(row) => row.id === providerId,
		);
		if (!provider) throw new Error("That network is not active");
		return provider;
	}
	const provider = await activeProvider(organizationId);
	if (!provider) {
		throw new Error("No mesh provider is active for this organization");
	}
	return provider;
};

export const meshJoinJob = defineJob({
	type: "mesh.join",
	queue: "abhash-infra",
	input: z.object({
		organizationId: z.string(),
		serverId: z.string(),
		/**
		 * Which network. Dokploy always names it; jobs queued by older
		 * versions without one join the preferred network.
		 */
		providerId: z.string().optional(),
		/** Switch Dokploy's own connection to the mesh address afterwards. */
		useForSsh: z.boolean().default(true),
	}),
	title: () => "Join the secure network",
	destructive: true,
	timeoutMs: 20 * 60_000,
	lock: (input) => ({ key: `server:${input.serverId}`, limit: 1 }),
	run: async ({ input, log, redact }) => {
		const provider = await requireProvider(
			input.organizationId,
			input.providerId,
		);
		// Tailscale and Headscale share one client on the server, which can
		// only be logged in to one of them at a time.
		const sharedClient = (await serverMemberships(input.serverId)).find(
			(entry) =>
				entry.providerId !== provider.id &&
				entry.provider.active &&
				entry.meshIp &&
				provider.kind !== "netbird" &&
				entry.provider.kind !== "netbird",
		);
		if (sharedClient) {
			throw new Error(
				`This server is already in ${sharedClient.provider.name}, which uses the same client as ${provider.name}. A server can be in only one of them.`,
			);
		}
		const client = await clientFor(provider);
		const row = await db.query.server.findFirst({
			where: eq(server.serverId, input.serverId),
			columns: { name: true, username: true },
		});
		if (!row) throw new Error("Server not found");
		const hostname = meshName(row.name);

		await log(`Making sure the ${provider.kind} groups and policy exist…`);
		const plan = await client.ensurePolicy(false);
		for (const line of [
			...plan.create,
			...plan.remove,
			...(plan.notes ?? []),
		]) {
			await log(`  ${line}`);
		}

		const enrollment = await client.createEnrollmentKey(hostname);
		// The key would otherwise appear in the job log.
		redact(enrollment.key);
		await log("Installing and enrolling the client…");
		const joined = await execPooled(
			input.serverId,
			asRoot(client.joinCommand(enrollment.key, hostname), row.username),
			{ timeoutMs: 10 * 60_000 },
		);
		if (joined.exitCode !== 0) {
			throw new Error(
				`Joining failed (exit ${joined.exitCode}): ${joined.stderr.slice(0, 400)}`,
			);
		}

		const status = await execPooled(
			input.serverId,
			asRoot(statusScript[provider.kind], row.username),
			{ timeoutMs: 60_000 },
		);
		const meshIp = readMeshIp(provider.kind, status.stdout);
		if (!meshIp) throw new Error("The client joined but reported no address");
		await log(`Mesh address: ${meshIp}`);

		await db
			.insert(abhashServerMesh)
			.values({
				serverId: input.serverId,
				providerId: provider.id,
				meshIp,
				meshHostname: hostname,
				status: "connected",
				joinedAt: new Date(),
				lastSeenAt: new Date(),
			})
			.onConflictDoUpdate({
				target: [abhashServerMesh.serverId, abhashServerMesh.providerId],
				set: {
					meshIp,
					meshHostname: hostname,
					status: "connected",
					joinedAt: new Date(),
					lastSeenAt: new Date(),
				},
			});
		// Only the network joined is read again; the others aren't touched.
		await syncOneNetwork(provider);

		const meta = await db.query.abhashServerMeta.findFirst({
			where: eq(abhashServerMeta.serverId, input.serverId),
			columns: { connectVia: true },
		});
		const onAnother = (await serverMemberships(input.serverId)).some(
			(row) =>
				row.providerId !== provider.id && row.provider.active && row.meshIp,
		);
		if (input.useForSsh && meta?.connectVia === "mesh" && onAnother) {
			// Already reached over a secure network; this one joins the list
			// of paths without changing how Dokploy connects.
			await log("Dokploy already connects over the secure network");
		} else if (input.useForSsh) {
			// Prove SSH works over the mesh before making it the way in, and
			// fall back to the public address if it does not.
			await db
				.update(abhashServerMeta)
				.set({ connectVia: "mesh", updatedAt: new Date() })
				.where(eq(abhashServerMeta.serverId, input.serverId));
			closeConnection(input.serverId);
			try {
				const check = await execPooled(input.serverId, "echo ok", {
					timeoutMs: 30_000,
				});
				if (check.stdout.trim() !== "ok") throw new Error("no reply");
				await log("SSH over the mesh works; using it from now on");
			} catch (error) {
				await db
					.update(abhashServerMeta)
					.set({ connectVia: "public", updatedAt: new Date() })
					.where(eq(abhashServerMeta.serverId, input.serverId));
				closeConnection(input.serverId);
				await log(
					`SSH over the mesh did not work (${error instanceof Error ? error.message : error}); keeping the public address`,
				);
			}
		}
		return { meshIp, hostname };
	},
});

export const meshLeaveJob = defineJob({
	type: "mesh.leave",
	queue: "abhash-infra",
	input: z.object({
		organizationId: z.string(),
		serverId: z.string(),
		/**
		 * Which network. Dokploy always names it; jobs queued by older
		 * versions without one leave the preferred network.
		 */
		providerId: z.string().optional(),
		/** The admin confirmed leaving the network Dokploy connects over. */
		confirm: z.boolean().default(false),
	}),
	title: () => "Leave the secure network",
	destructive: true,
	timeoutMs: 10 * 60_000,
	lock: (input) => ({ key: `server:${input.serverId}`, limit: 1 }),
	run: async ({ input, log }) => {
		const provider = await requireProvider(
			input.organizationId,
			input.providerId,
		);
		// Checked again here, right before anything changes: time passes
		// between the request and the job, an approval may sit in between.
		const check = await checkLeave({
			organizationId: input.organizationId,
			serverId: input.serverId,
			providerId: provider.id,
		});
		if (!check.allowed) throw new Error(check.reason ?? "Leaving is refused");
		if (check.needsConfirm && !input.confirm) {
			throw new Error(`${check.reason} Confirm to leave anyway.`);
		}
		if (check.needsConfirm) await log(check.reason as string);
		const client = await clientFor(provider);
		const existing = await serverMesh(input.serverId, provider.id);
		if (input.providerId && !existing) {
			// Nothing to leave; changing the route would only cut access.
			throw new Error(`This server isn't in ${provider.name}`);
		}
		const membership = and(
			eq(abhashServerMesh.serverId, input.serverId),
			eq(abhashServerMesh.providerId, provider.id),
		);
		// Another active network the server stays on keeps it reachable.
		const staying = (await serverMemberships(input.serverId)).some(
			(row) =>
				row.providerId !== provider.id && row.provider.active && row.meshIp,
		);

		if (staying && existing) {
			// Forget this network first, so the next connection goes over one
			// the server stays on rather than the one being shut down.
			await db.delete(abhashServerMesh).where(membership);
		} else {
			// Come back over the public address first, or the next step cuts
			// the connection it is running on.
			await db
				.update(abhashServerMeta)
				.set({ connectVia: "public", updatedAt: new Date() })
				.where(eq(abhashServerMeta.serverId, input.serverId));
		}
		closeConnection(input.serverId);

		const target = await db.query.server.findFirst({
			where: eq(server.serverId, input.serverId),
			columns: { username: true },
		});
		let left: Awaited<ReturnType<typeof execPooled>>;
		try {
			left = await execPooled(
				input.serverId,
				asRoot(client.leaveCommand(), target?.username),
				{ timeoutMs: 120_000 },
			);
		} catch (error) {
			if (staying && existing) {
				const { provider: _network, ...row } = existing;
				await db.insert(abhashServerMesh).values(row).onConflictDoNothing();
			}
			throw error;
		}
		await log(`Client stopped (exit ${left.exitCode})`);
		if (existing?.peerId) {
			await client.removePeer(existing.peerId).catch(async (error) => {
				await log(`Could not delete the peer: ${error}`);
			});
		}
		await db.delete(abhashServerMesh).where(membership);
		return { removed: !!existing?.peerId };
	},
});

export const meshSyncJob = defineJob({
	type: "mesh.sync",
	queue: "abhash-infra",
	input: z.object({ organizationId: z.string() }),
	title: () => "Sync the secure network",
	timeoutMs: 5 * 60_000,
	run: async ({ input, log }) => {
		const result = await syncPeers(input.organizationId);
		await log(`${result.matched} of ${result.peers} peers matched a server`);
		return result;
	},
});
